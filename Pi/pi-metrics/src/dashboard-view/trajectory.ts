import { clean } from "../format.ts";
import type { Column } from "../kit/layout/columns.ts";
import { Line } from "../kit/layout/line.ts";
import type { Look } from "../kit/layout/look.ts";
import { Reader, type Reading } from "../kit/layout/reader.ts";
import type { Action } from "../kit/layout/view.ts";
import { plural } from "../kit/text.ts";
import type { TrajectoryEvent, TrajectoryPoint } from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import { Chart, promptOf } from "./chart.ts";
import { cacheMark, type Mark } from "./colors.ts";
import type { Preview, Surroundings, Tab, Update } from "./contract.ts";
import { flow, group, tiles, type Fact, type Remark } from "./figures.ts";
import { fmtClock, fmtMs, fmtRate, fmtTok, fmtUsd } from "./format.ts";
import { History, type Toward } from "./history.ts";
import { indented, PagedList } from "./list-tab.ts";
import { sparkline } from "./meters.ts";
import { TurnReader } from "./turn-reader.ts";

const EVENT_MARKS = new Map<string, Mark>([
  ["compaction", ["text", "◆"]],
  ["branch_switch", ["text", "◆"]],
  ["model_switch", ["text", "⇄"]],
  ["retry_http", ["warning", "↻"]],
  ["cache_eviction", ["warning", "✕"]],
  ["cache_miss", ["warning", "✕"]],
  ["abort", ["warning", "!"]],
  ["error", ["warning", "!"]],
]);
const markOf = ({ kind }: TrajectoryEvent): Mark => EVENT_MARKS.get(kind) ?? ["muted", "•"];

/** A higher chart would not tell more, and a lower one nothing. */
const TALLEST = 14;
const LOWEST = 4;
/** From here on the figures of the step stand above the chart, instead of below it in as few rows as they need. */
const ROOMY = 14;

/** The steps go from left to right, and of the events the latest comes first. */
const STEPS_TOWARD: Readonly<Record<string, Toward>> = { home: "oldest", left: "older", right: "newer", end: "latest" };
const EVENTS_TOWARD: Readonly<Record<string, Toward>> = {
  home: "latest",
  up: "newer",
  pageUp: "newer",
  down: "older",
  pageDown: "older",
  end: "oldest",
};

function stepFacts(point: TrajectoryPoint, steps: number): Remark[] {
  const { cacheRead, freshInput, cacheWrite, output, reasoning, ttftMs, effTps, costUsd, equivalentCost } = point;
  return [
    ["accent", `Step ${point.stepIndex + 1} of ${steps}`],
    ["text", `${fmtTok(promptOf(point))} prompt`],
    ["text", `${fmtUsd(costUsd)}${equivalentNote({ cost: costUsd, equivalentCost })}`],
    lossOf(point),
    `${fmtTok(cacheRead)} cached`,
    freshInput > 0 && `${fmtTok(freshInput)} new`,
    cacheWrite > 0 && `${fmtTok(cacheWrite)} written`,
    `${fmtTok(output)} out`,
    reasoning > 0 && `${fmtTok(reasoning)} thinking`,
    ttftMs !== null && `TTFT ${fmtMs(ttftMs)}`,
    effTps !== null && fmtRate(effTps),
    point.model && clean(point.model),
  ];
}

/** What went wrong with the cache; false when nothing did. */
function lossOf({ cacheStatus }: TrajectoryPoint): Mark | false {
  const [color, word] = cacheMark(cacheStatus);
  return color === "warning" && [color, word.replace("! ", "! cache ")];
}

function stepTiles(point: TrajectoryPoint, steps: number, width: number, look: Look): string[] {
  const { cacheRead, freshInput, cacheWrite, output, ttftMs, effTps, costUsd, equivalentCost } = point;
  return tiles(
    [
      {
        name: "Step",
        value: `${point.stepIndex + 1} of ${steps}`,
        color: "accent",
        remarks: [fmtClock(point.timestampMs), point.model && clean(point.model)],
      },
      {
        name: "Prompt",
        value: fmtTok(promptOf(point)),
        remarks: [
          `${fmtTok(cacheRead)} cached`,
          freshInput > 0 && `${fmtTok(freshInput)} new`,
          cacheWrite > 0 && `${fmtTok(cacheWrite)} written`,
        ],
      },
      {
        name: "Output",
        value: fmtTok(output),
        remarks: [ttftMs !== null && `TTFT ${fmtMs(ttftMs)}`, effTps !== null && fmtRate(effTps)],
      },
      {
        name: "Cost",
        value: fmtUsd(costUsd),
        remarks: [equivalentNote({ cost: costUsd, equivalentCost }).trim(), lossOf(point)],
      },
    ],
    width,
    look,
  );
}

/** The highest value of each figure, and its course over the steps on display. */
function courses(points: readonly TrajectoryPoint[], width: number, look: Look): string[] {
  type Series = readonly [name: string, values: readonly (number | null)[], format: (value: number) => string];
  const series: readonly Series[] = [
    ["Cost", points.map(({ costUsd }) => costUsd), fmtUsd],
    ["TTFT", points.map(({ ttftMs }) => ttftMs), fmtMs],
    ["Speed", points.map(({ effTps }) => effTps), fmtRate],
  ];
  const facts = series.map(([name, values, format]): Fact | false => {
    const known = values.filter((value): value is number => value !== null);
    return (
      known.length > 0 && {
        name,
        value: format(Math.max(...known)),
        remarks: [["text", sparkline(values, Math.max(8, width - 34))]],
      }
    );
  });
  return group("Per step", facts, width, look, { value: "highest", color: "muted" });
}

/** How the prompt grew from step to step, and what happened on the way. */
export class Trajectory implements Tab {
  readonly label = "Trajectory";
  readonly about = "the prompt of every step, and what happened";
  readonly beside = 200;
  readonly #around: Surroundings;
  readonly #points: History<"points">;
  readonly #events: History<"events">;
  readonly #turns: TurnReader;
  readonly #list: PagedList<TrajectoryEvent>;
  readonly #marks = new Map<number, Mark>();
  #latestFirst: readonly TrajectoryEvent[] = [];
  #steps = 0;
  #eventCount = 0;
  /** The selected step among those that are here; null goes on with the latest. */
  #cursor: number | null = null;

  constructor(around: Surroundings) {
    this.#around = around;
    this.#points = new History(around, "points");
    this.#events = new History(around, "events");
    this.#turns = new TurnReader(around);
    this.#list = new PagedList<TrajectoryEvent>(
      around,
      {
        title: "Events",
        items: () => this.#latestFirst,
        id: ({ id }) => id,
        columns: this.#columns(),
        empty: "Nothing out of the ordinary.",
        detail: (event) => this.#readEvent(event),
      },
      (key) => this.#turnEvents(key),
    );
  }

  get actions(): readonly Action[] {
    const move = (key: string, label: string, rank?: number): Action => ({
      key,
      label,
      ...(rank ? { rank } : {}),
      run: () => void this.press(key, ""),
    });
    const label = this.#eventCount ? plural(this.#eventCount, "event") : "events";
    if (!this.#points.items.length) return this.#eventCount ? [move("e", label)] : [];
    return [
      move("left", "step"),
      move("right", ""),
      move("enter", "read this step", 1),
      move("e", label, 1),
      move("home", "first", 3),
      move("end", "latest", 3),
    ];
  }

  receive({ snapshot, delta, trim }: Update): void {
    if (delta.type === "live_tick") return;
    this.#turns.receive(delta);
    if (delta.type === "patch" && !delta.pointsAppend && !delta.eventsAppend) return;
    const { trajectory, listTotals } = snapshot;
    this.#steps = listTotals.points;
    this.#eventCount = listTotals.events;
    this.#points.update(trajectory.points, listTotals.points, delta.type === "snapshot");
    this.#events.update(trajectory.events, listTotals.events, delta.type === "snapshot");
    if (trim && this.#cursor !== null && !this.#points.reading) this.#cursor = Math.max(0, this.#cursor - trim.points);
    const wasFirst = this.#list.selected === this.#latestFirst[0];
    if (this.#indexEvents() && wasFirst && !this.#events.reading && this.#list.reading === undefined) {
      const [latest] = this.#latestFirst;
      if (latest) this.#list.select(latest.id);
    }
  }

  press(key: string, _text = ""): boolean {
    const toward = STEPS_TOWARD[key];
    if (toward) this.#moveStep(toward);
    else if (key === "enter") this.#readStep();
    else if (key === "e" || key === "up" || key === "down") this.#openEvents();
    else return false;
    return true;
  }

  scroll(rows: number): void {
    this.#moveStep(rows < 0 ? "older" : "newer");
  }

  preview(): Preview | undefined {
    if (!this.#latestFirst.length) return undefined;
    return { view: this.#list, open: () => this.#openEvents() };
  }

  draw(width: number, rows: number, look: Look): Line[] {
    const points = this.#points.items;
    if (!points.length)
      return indented([
        look.fg("text", look.bold("No step yet")),
        ...flow(["The chart shows the prompt of each request, and what of it was cached."], width - 3, look),
      ]);
    const chart = new Chart(points, this.#cursor, width);
    const step = points[this.#cursor ?? points.length - 1] ?? points.at(-1)!;
    const inner = width - 3;
    const draw = (height: number): Line[] =>
      chart.draw(height, this.#marks, look, (at) => {
        this.#cursor = at;
      });
    if (rows < ROOMY) {
      const facts = flow(stepFacts(step, this.#steps), inner, look);
      return [...draw(Math.max(LOWEST, rows - facts.length)), ...indented(facts)].slice(0, rows);
    }
    const legend = `${look.fg("text", look.bold("Prompt"))}   ${look.fg("text", "█ new")}  ${look.fg("muted", "░ cached")}`;
    const above = [...stepTiles(step, this.#steps, inner, look), "", legend, ...flow([this.#pageNote()], inner, look)];
    const below = ["", ...courses(chart.visible, inner, look)];
    const room = rows - above.length;
    const hasCourses = room - below.length >= LOWEST + 2;
    const height = Math.min(TALLEST, hasCourses ? room - below.length : room);
    return [...indented(above), ...draw(height), ...(hasCourses ? indented(below) : [])];
  }

  #columns(): Column<TrajectoryEvent>[] {
    const { look } = this.#around;
    const muted = (text: string): string => look.fg("muted", text);
    return [
      { head: "", cell: (event) => markOf(event)[1], paint: (text, event) => look.fg(markOf(event)[0], text) },
      { head: "latest first", min: 14, lines: 2, cell: ({ label }) => clean(label) },
      { head: "what happened", min: 16, lines: 1, rank: 2, cell: ({ detail }) => clean(detail), paint: muted },
      { head: "time", align: "right", rank: 1, cell: ({ timestampMs }) => fmtClock(timestampMs), paint: muted },
    ];
  }

  #readEvent({ label, detail, timestampMs, stepIndex }: TrajectoryEvent): Reading {
    const facts = [fmtClock(timestampMs), stepIndex !== null && `at step ${stepIndex + 1}`];
    return { title: clean(label), head: [(width, look) => flow(facts, width, look)], body: detail };
  }

  #pageNote(): string {
    const { reading, first, last } = this.#points;
    return reading ? `steps ${first + 1} to ${last + 1}, End: the latest` : "";
  }

  /** The last mark of each step, and the events for the list. True when there are others than before. */
  #indexEvents(): boolean {
    const { items } = this.#events;
    if (items.length === this.#latestFirst.length && items.at(-1) === this.#latestFirst[0]) return false;
    this.#latestFirst = items.toReversed();
    this.#marks.clear();
    for (const event of items)
      if (event.stepIndex !== null && EVENT_MARKS.has(event.kind)) this.#marks.set(event.stepIndex, markOf(event));
    return true;
  }

  #readStep(): void {
    const { items } = this.#points;
    const step = items[this.#cursor ?? items.length - 1];
    if (step) this.#around.open(new Reader(() => this.#turns.read(step.entryId)));
  }

  #openEvents(): void {
    this.#around.open(this.#list);
  }

  #moveStep(toward: Toward): void {
    const last = this.#points.items.length - 1;
    const at = this.#cursor ?? last;
    const isTurned = this.#points.turn(toward, at === (toward === "older" ? 0 : last), (index) => {
      this.#cursor = index;
    });
    if (toward === "latest") this.#cursor = null;
    else if (!isTurned)
      this.#cursor = toward === "oldest" ? 0 : Math.max(0, Math.min(last, at + (toward === "older" ? -1 : 1)));
  }

  #turnEvents(key: string): boolean {
    const toward = EVENTS_TOWARD[key];
    const { selected } = this.#list;
    if (!toward || !selected) return false;
    const events = this.#events;
    const edge = this.#latestFirst.at(toward === "older" ? -1 : 0);
    return events.turn(toward, selected === edge, (index) => {
      this.#indexEvents();
      const id = events.items[index]?.id;
      if (id !== undefined) this.#list.select(id);
    });
  }
}
