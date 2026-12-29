import { cellWidth } from "../kit/layout/cells.ts";
import { Line } from "../kit/layout/line.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import { pack } from "../kit/layout/pack.ts";
import type { Reading } from "../kit/layout/reader.ts";
import type { Action } from "../kit/layout/view.ts";
import { plural } from "../kit/text.ts";
import type { CodemodeInspection } from "../protocol/inspection.ts";
import type { Question } from "../protocol/questions.ts";
import type { CodemodeExecutionSummary, DashboardSnapshot } from "../protocol/snapshot.ts";
import type { Preview, Surroundings, Tab, Update } from "./contract.ts";
import { flow, tiles, type Remark } from "./figures.ts";
import { fmtClock, fmtMs, fmtTok, fmtUsd } from "./format.ts";
import { Detail, Glance, History, type Toward } from "./history.ts";
import { belowFigures, indented, previewOf, type Block } from "./list-tab.ts";
import { callColumns, callName, colorOf, extentOf, type Call, type Span } from "./waterfall.ts";

/** From here on the scripts have a row of their own. */
const SCRIPTED = 12;
const AIRY = 16;
const ZOOMS = [1, 2, 4, 8] as const;

const STATUS_SIGNS = new Map([
  ["running", " ●"],
  ["error", " ✕"],
]);

const SCRIPT = "script";
const SCRIPTS_TOWARD: Readonly<Record<string, Toward>> = { home: "oldest", "[": "older", "]": "newer", end: "latest" };

/** What a script or one of its calls did, on the time line of the script. */
export class Codemode implements Tab {
  readonly label = "Codemode";
  readonly about = "the calls of each script on one time line";
  readonly beside = 200;
  readonly #around: Surroundings;
  readonly #history: History<"codemode">;
  readonly #detail: Detail<Extract<Question, { kind: "codemode" }>>;
  readonly #glance = new Glance();
  readonly #list: List<Call>;
  readonly #laid = new WeakMap<CodemodeInspection, readonly Block[]>();
  #snap: DashboardSnapshot | undefined;
  /** The script on show; undefined goes on with the latest. */
  #picked: string | undefined;
  #calls: readonly Call[] = [];
  #zoom: (typeof ZOOMS)[number] = 1;

  constructor(around: Surroundings) {
    this.#around = around;
    this.#history = new History(around, "codemode");
    this.#detail = new Detail(around);
    this.#list = new List<Call>(around, {
      title: this.label,
      items: () => this.#calls,
      id: ({ id }) => id,
      columns: callColumns(around.look, () => this.#shown),
      empty: "",
      detail: (call) => this.#read(call),
    });
  }

  get actions(): readonly Action[] {
    if (!this.#run) return [];
    const key = (name: string, label: string, rank: number): Action => ({
      key: name,
      label,
      rank,
      run: () => void this.press(name, ""),
    });
    const { items } = this.#history;
    return [
      ...this.#list.actions,
      ...(items.length > 1 || this.#history.first > 0
        ? [key("[", "earlier script", 1), key("]", "later script", 1), key("s", "all scripts", 2)]
        : []),
      key("+", `${this.#zoom === 8 ? 8 : this.#zoom * 2}× zoom`, 3),
      ...(this.#zoom > 1 ? [key("-", "less zoom", 3)] : []),
    ];
  }

  badge({ codemode }: DashboardSnapshot): string {
    return codemode.activeCount ? ` ●${codemode.activeCount}` : "";
  }

  receive({ snapshot, delta }: Update): void {
    if (delta.type === "snapshot") this.#detail.forget();
    else if (snapshot.codemode === this.#snap?.codemode) return;
    this.#snap = snapshot;
    this.#history.update(snapshot.codemode.executions, snapshot.listTotals.codemode, delta.type === "snapshot");
    this.#collect();
  }

  press(key: string, text: string): boolean {
    const zoom = ZOOMS.indexOf(this.#zoom);
    const toward = SCRIPTS_TOWARD[key];
    if (toward) this.#go(toward);
    else if (key === "+" || key === "=") this.#zoom = ZOOMS[Math.min(zoom + 1, ZOOMS.length - 1)] ?? 1;
    else if (key === "-") this.#zoom = ZOOMS[Math.max(zoom - 1, 0)] ?? 1;
    else if (key === "s") this.#pick();
    else return this.#list.press(key, text);
    return true;
  }

  scroll(rows: number): void {
    this.#list.scroll(rows);
  }

  draw(width: number, rows: number, look: Look): Line[] {
    const run = this.#run;
    if (!run)
      return indented([
        look.fg("text", look.bold("No script yet")),
        ...flow(["Compare the calls of a codemode script on one time line."], width - 3, look),
      ]);
    const scripts = rows >= SCRIPTED && this.#history.items.length > 1 ? [this.#scripts(width, look)] : [];
    const top = scripts.length && rows >= AIRY ? [...scripts, new Line()] : scripts;
    const list = belowFigures((room) => this.#figures(run, room, look), this.#list, width, rows - top.length, look);
    return [...top, ...list];
  }

  preview(): Preview | undefined {
    if (!this.#run) return undefined;
    return previewOf(
      this.#list,
      this.#glance,
      ({ id, run }) => `${run.callId} ${id}`,
      (call) => this.#read(call),
    );
  }

  get #index(): number {
    const { items } = this.#history;
    const at = this.#picked === undefined ? -1 : items.findIndex(({ callId }) => callId === this.#picked);
    return at < 0 ? items.length - 1 : at;
  }

  get #run(): CodemodeExecutionSummary | undefined {
    return this.#history.items[this.#index];
  }

  /** The number of a script, counted from the first of the branch. */
  #number(index: number): number {
    return (this.#history.reading ? this.#history.first : (this.#snap?.codemode.firstRun ?? 0)) + index + 1;
  }

  /** Zoomed, the time line begins shortly before the selected call. */
  get #shown(): Span {
    const run = this.#run;
    const extent = run ? extentOf(run) : 1;
    const length = extent / this.#zoom;
    const start = (this.#list.selected?.span?.startOffsetMs ?? 0) - length / 8;
    const from = Math.max(0, Math.min(start, extent - length));
    return { from, to: from + length };
  }

  #collect(): void {
    const run = this.#run;
    this.#calls = run
      ? [
          { id: SCRIPT, name: `Script ${this.#number(this.#index)}`, run },
          ...run.spans.map((span) => ({ id: span.spanId, name: span.name, run, span })),
        ]
      : [];
  }

  #choose(index: number): void {
    const { items, reading } = this.#history;
    this.#picked = index === items.length - 1 && !reading ? undefined : items[index]?.callId;
    this.#collect();
    this.#list.select(SCRIPT);
  }

  #go(toward: Toward): void {
    const last = this.#history.items.length - 1;
    const at = this.#index;
    const choose = (index: number): void => this.#choose(index);
    if (this.#history.turn(toward, at === (toward === "older" ? 0 : last), choose)) return;
    const next = { oldest: 0, older: at - 1, newer: at + 1, latest: last }[toward];
    choose(Math.max(0, Math.min(next, last)));
  }

  /** The scripts around the one on show, and all of them behind "More". */
  #scripts(width: number, look: Look): Line {
    const at = this.#index;
    const chips = this.#history.items.map(({ status }, index) => ({
      index,
      label: `${this.#number(index)}${STATUS_SIGNS.get(status) ?? ""}`,
      ...(index === at ? {} : { rank: Math.abs(index - at) }),
    }));
    const more = (count: number): string => ` More ${count} `;
    const name = "Script";
    const { rows, hidden } = pack(chips, width - name.length - 3, {
      width: ({ label }) => cellWidth(label) + 2,
      more: (count) => cellWidth(more(count)),
    });
    const line = new Line(`  ${look.fg("muted", name)} `);
    for (const { index, label } of rows[0] ?? []) {
      const text = ` ${label} `;
      const drawn = index === at ? look.bg("selectedBg", look.fg("accent", look.bold(text))) : look.fg("muted", text);
      line.add(drawn, () => this.#choose(index));
    }
    if (hidden.length) line.add(look.fg("accent", more(hidden.length)), () => this.#pick());
    return line;
  }

  #pick(): void {
    const { look, back } = this.#around;
    const scripts = () => this.#history.items.map((run, index) => ({ run, index })).toReversed();
    const list = new List<ReturnType<typeof scripts>[number]>(this.#around, {
      title: "Scripts",
      items: scripts,
      id: ({ run }) => run.callId,
      columns: [
        {
          head: "script",
          min: 8,
          cell: ({ run, index }) => `${this.#number(index)}${STATUS_SIGNS.get(run.status) ?? ""}`,
        },
        {
          head: "began",
          align: "right",
          cell: ({ run }) => fmtClock(run.startedAtMs),
          paint: (text) => look.fg("muted", text),
        },
        { head: "time", align: "right", cell: ({ run }) => fmtMs(run.wallMs) },
        { head: "calls", align: "right", cell: ({ run }) => String(run.spans.length) },
        { head: "cost", align: "right", rank: 1, cell: ({ run }) => (run.costUsd ? fmtUsd(run.costUsd) : "") },
      ],
      empty: "",
      choose: {
        label: "show",
        run: ({ index }) => {
          back();
          this.#choose(index);
        },
      },
    });
    list.select(this.#run?.callId ?? "");
    this.#around.open(list);
  }

  #figures(run: CodemodeExecutionSummary, width: number, look: Look): string[] {
    const { codemode } = this.#snap!;
    const { activeCount, liveToolConcurrency: atTools, liveModelCallConcurrency: atModels } = codemode;
    const speedup = run.wallMs > 0 ? run.totalWorkMs / run.wallMs : 1;
    return tiles(
      [
        activeCount
          ? {
              name: "Scripts running",
              value: String(activeCount),
              color: "accent",
              remarks: [atTools > 0 && plural(atTools, "tool"), atModels > 0 && plural(atModels, "model")],
            }
          : { name: "Scripts", value: String(codemode.totalExecutions) },
        {
          name: `Script ${this.#number(this.#index)}`,
          value: fmtMs(run.wallMs),
          color: run.status === "error" ? "warning" : undefined,
          remarks: [speedup > 1.05 && `${speedup.toFixed(1)}× faster than one by one`],
        },
        {
          name: "Calls at once",
          value: String(run.peakConcurrency),
          remarks: [codemode.peakConcurrency > run.peakConcurrency && `${codemode.peakConcurrency} in another script`],
        },
        codemode.totalModelCallCostUsd > 0 && {
          name: "Cost of models",
          value: fmtUsd(codemode.totalModelCallCostUsd),
          remarks: [codemode.totalExecutions > 1 && "in all scripts"],
        },
      ],
      width,
      look,
      true,
    );
  }

  #read(call: Call): Reading {
    const { run, span } = call;
    const status = span?.status ?? run.status;
    const question = { kind: "codemode" as const, callId: run.callId, ...(span ? { spanId: span.spanId } : {}) };
    const answer = this.#detail.of(question, status);
    const facts = [
      status !== "ok" && ([colorOf(call), status] as const),
      ...(span ? spanFacts(span) : scriptFacts(run)),
    ];
    return {
      title: callName(call),
      head: [(width, look) => flow(facts, width, look)],
      body: answer === undefined ? "Reading…" : answer ? this.#body(answer, call) : "Nothing more is known of it.",
    };
  }

  #body(answer: CodemodeInspection, { span }: Call): readonly Block[] {
    const known = this.#laid.get(answer);
    if (known) return known;
    const part = (title: string, text: string | null): Block[] =>
      text ? [(_width, look) => [look.fg("text", look.bold(title))], text, ""] : [];
    const parts = [
      ...part("Error", answer.error),
      ...(span ? part("Arguments", answer.argsText) : part("Script", answer.scriptCode)),
      ...part("Result", answer.resultPreview),
    ];
    const blocks = parts.length
      ? parts
      : [span ? "It was given nothing." : "Its text stands in the turn that called it."];
    this.#laid.set(answer, blocks);
    return blocks;
  }
}

function spanFacts(span: NonNullable<Call["span"]>): Remark[] {
  const { startOffsetMs, endOffsetMs, durationMs, costUsd, tokens, model } = span;
  return [
    ["text", fmtMs(durationMs)],
    startOffsetMs === null
      ? "began at an unknown time"
      : endOffsetMs === null
        ? `since ${fmtMs(startOffsetMs)}`
        : `from ${fmtMs(startOffsetMs)} to ${fmtMs(endOffsetMs)}`,
    model,
    Boolean(costUsd) && ["text", fmtUsd(costUsd)],
    Boolean(tokens) && `${fmtTok(tokens)} tokens`,
  ];
}

function scriptFacts(run: CodemodeExecutionSummary): Remark[] {
  const tokens = run.modelUsageTokens ?? run.inclusiveUsageTokens;
  return [
    ["text", fmtMs(run.wallMs)],
    `${fmtMs(run.totalWorkMs)} of work`,
    run.toolCount > 0 && plural(run.toolCount, "tool call"),
    run.modelCallCount > 0 && plural(run.modelCallCount, "model call"),
    `${run.peakConcurrency} at once`,
    Boolean(run.costUsd) && ["text", fmtUsd(run.costUsd)],
    Boolean(tokens?.totalTokens) &&
      `${fmtTok(tokens?.totalTokens)} tokens${run.modelUsageTokens ? "" : " with its tools"}`,
    Boolean(tokens?.cacheRead) && `${fmtTok(tokens?.cacheRead)} cached`,
  ];
}
