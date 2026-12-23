import { plural } from "../kit/text.ts";
import type { CodemodeInspection } from "../protocol/inspection.ts";
import type { Question } from "../protocol/questions.ts";
import type { CodemodeExecutionSummary, CodemodeSpanSummary, DashboardSnapshot } from "../protocol/snapshot.ts";
import { field } from "./cells.ts";
import type { DashboardHost, Frame, Hint, Tab, Update } from "./contract.ts";
import { fmtMs, fmtTok, fmtUsd } from "./format.ts";
import { Detail, History } from "./history.ts";
import { page } from "./list.ts";
import type { Palette } from "./palette.ts";
import { chipBar, Selection, type Line, type Row } from "./rows.ts";
import { group, tiles, type Group } from "./sheet.ts";
import { callTable } from "./waterfall.ts";

const STATUS_SIGNS = new Map([
  ["running", " ●"],
  ["error", " ✕"],
]);
/** Scripts one can choose from at once. */
const CHIPS = 8;

/** What one script did, all its calls together. */
function scriptGroup(
  title: string,
  run: CodemodeExecutionSummary,
  costOfAll: number,
  cols: number,
  p: Palette,
  names: number,
): Group {
  const tokens = run.modelUsageTokens ?? run.inclusiveUsageTokens;
  return group(
    title,
    [
      { name: "Work", value: fmtMs(run.totalWorkMs), remarks: ["of all calls together"] },
      {
        name: "Calls",
        value: String(run.toolCount + run.modelCallCount),
        remarks: [
          run.toolCount > 0 && plural(run.toolCount, "tool"),
          run.modelCallCount > 0 && plural(run.modelCallCount, "model"),
        ],
      },
      Boolean(run.costUsd && run.costUsd !== costOfAll) && {
        name: "Cost",
        value: fmtUsd(run.costUsd),
        remarks: [run.inclusiveUsageTokens && "with its tools"],
      },
      Boolean(tokens?.totalTokens) && {
        name: "Tokens",
        value: fmtTok(tokens?.totalTokens),
        remarks: [
          run.modelUsageTokens ? "of its models" : "with its tools",
          `${fmtTok(tokens?.input)} input`,
          `${fmtTok(tokens?.output)} output`,
          Boolean(tokens?.cacheRead) && `${fmtTok(tokens?.cacheRead)} cached`,
          Boolean(tokens?.cacheWrite) && `${fmtTok(tokens?.cacheWrite)} written`,
        ],
      },
    ],
    cols,
    p,
    {},
    names,
  );
}

/** One call, or the script itself when it called nothing. */
function callGroup(
  span: CodemodeSpanSummary | undefined,
  details: CodemodeInspection | null,
  cols: number,
  p: Palette,
  names: number,
): Group {
  const error = span?.error ?? details?.error;
  return group(
    span ? field(span, span.name) : "Script",
    [
      span !== undefined && {
        name: "Time",
        value: fmtMs(span.durationMs),
        remarks: [
          span.startOffsetMs === null
            ? "began at an unknown time"
            : `from ${fmtMs(span.startOffsetMs)} to ${fmtMs(span.endOffsetMs)}`,
          span.status !== "ok" && p[span.status === "running" ? "accent" : "warn"](span.status),
        ],
      },
      Boolean(span?.costUsd) && {
        name: "Cost",
        value: fmtUsd(span?.costUsd),
        remarks: [Boolean(span?.tokens) && `${fmtTok(span?.tokens)} tokens`],
      },
      Boolean(error) && { name: "Error", remarks: [p.warn(`! ${field(span ?? details ?? {}, error ?? "")}`)] },
      Boolean(details?.argsText) && {
        name: "Arguments",
        remarks: [p.fg2(field(details ?? {}, details?.argsText ?? ""))],
      },
      Boolean(details?.resultPreview) && {
        name: "Result",
        remarks: [p.fg2(field(details ?? {}, details?.resultPreview ?? ""))],
      },
      Boolean(details?.scriptCode) && { name: "Script", remarks: [field(details ?? {}, details?.scriptCode ?? "")] },
    ],
    cols,
    p,
    {},
    names,
  );
}

export class Codemode implements Tab {
  readonly label = "Codemode";
  readonly short = "Cmd";
  readonly hints: readonly Hint[] = [
    ["[ ]", "script"],
    ["End", "the latest"],
    ["↑↓", "call"],
    ["+ −", "zoom"],
    ["Enter", "details"],
    ["q", "close"],
  ];
  readonly #history: History<"codemode">;
  readonly #detail: Detail<Extract<Question, { kind: "codemode" }>>;
  readonly #span = new Selection();
  #selected = 0;
  #zoom: 1 | 2 | 4 = 1;
  #extent = 1;

  constructor(host: DashboardHost) {
    this.#history = new History(host, "codemode");
    this.#detail = new Detail(host);
  }

  badge({ codemode }: DashboardSnapshot) {
    return codemode.activeCount ? ` ●${codemode.activeCount}` : "";
  }
  get #current() {
    return this.#history.items[this.#selected];
  }

  receive({ snapshot }: Update) {
    const previous = this.#current;
    const { codemode } = snapshot;
    this.#history.update(codemode.executions, snapshot.listTotals.codemode);
    if (previous === this.#current) return;
    if (previous && previous.callId !== this.#current?.callId) {
      const followed = this.#history.items.findIndex((run) => run.callId === previous.callId);
      if (followed >= 0) this.#selected = followed;
      else {
        this.#selected = Math.max(0, Math.min(this.#selected, this.#history.items.length - 1));
        this.#span.index = 0;
        this.#detail.clear();
      }
    }
    this.#measure();
  }

  #measure() {
    const run = this.#current;
    this.#extent = Math.max(1, run?.wallMs ?? 0);
    for (const span of run?.spans ?? [])
      this.#extent = Math.max(this.#extent, span.endOffsetMs ?? (span.startOffsetMs ?? 0) + span.durationMs);
  }

  #inspect() {
    const run = this.#current;
    if (!this.#detail.open || !run) return;
    const spanId = run.spans[this.#span.index]?.spanId;
    const last = this.#detail.target;
    if (last?.callId === run.callId && last.spanId === spanId && this.#detail.value) return;
    this.#detail.load({ kind: "codemode", callId: run.callId, spanId });
  }

  #select(index: number) {
    this.#selected = index;
    this.#span.index = 0;
    this.#detail.clear();
    this.#measure();
    this.#inspect();
  }

  #switchRun(key: string) {
    const history = this.#history;
    const last = Math.max(0, history.items.length - 1);
    if (history.first > 0 && (key === "home" || (key === "[" && this.#selected === 0))) {
      history.go(key === "home" ? 0 : history.first - 1, "older", (index) => this.#select(index));
    } else if (key === "end") {
      history.resume();
      this.#select(Math.max(0, history.items.length - 1));
    } else if (history.reading && key === "]" && this.#selected >= last) {
      history.go(history.last + 1, "newer", (index) => this.#select(index));
    } else if (key === "home") this.#select(0);
    else this.#select(Math.max(0, Math.min(last, this.#selected + (key === "[" ? -1 : 1))));
  }

  press(key: string) {
    if (["[", "]", "home", "end"].includes(key)) return this.#switchRun(key);
    if (key === "+" || key === "=") this.#zoom = this.#zoom === 1 ? 2 : 4;
    if (key === "-") this.#zoom = this.#zoom === 4 ? 2 : 1;
    if (key === "escape") this.#detail.open = false;
    if (key === "enter") {
      this.#detail.open = !this.#detail.open;
      this.#inspect();
    }
    if (key === "up" || key === "down") {
      this.#span.move(key, this.#current?.spans.length ?? 0);
      this.#inspect();
    }
  }

  /** The number of the script on display, counted from the first of the branch. */
  #number({ codemode }: DashboardSnapshot, index: number): number {
    return (this.#history.reading ? this.#history.first : codemode.firstRun) + index + 1;
  }

  #tiles(snap: DashboardSnapshot, run: CodemodeExecutionSummary, cols: number, p: Palette): string[] {
    const { activeCount, liveToolConcurrency, liveModelCallConcurrency, totalExecutions } = snap.codemode;
    const { peakConcurrency, totalModelCallCostUsd } = snap.codemode;
    const atWork = [
      liveToolConcurrency > 0 && plural(liveToolConcurrency, "tool"),
      liveModelCallConcurrency > 0 && plural(liveModelCallConcurrency, "model"),
    ].filter(Boolean);
    const speedup = run.wallMs > 0 ? run.totalWorkMs / run.wallMs : 1;
    const faster = `${speedup.toFixed(1)}× faster`;
    return tiles(
      [
        activeCount
          ? {
              name: "Scripts running",
              value: String(activeCount),
              tone: "accent",
              remarks: [atWork.length > 0 && `${atWork.join(" and ")} at work`, atWork.join(", ")],
            }
          : { name: "Scripts", value: String(totalExecutions) },
        {
          name: `Script ${this.#number(snap, this.#selected)}`,
          value: fmtMs(run.wallMs),
          tone: run.status === "error" ? "warn" : undefined,
          remarks: speedup > 1.05 ? [`${faster} than one by one`, faster] : [],
        },
        {
          name: "Calls at once",
          value: String(run.peakConcurrency),
          remarks: [peakConcurrency > run.peakConcurrency && `${peakConcurrency} in another script`],
        },
        totalModelCallCostUsd > 0 && {
          name: "Cost of models",
          value: fmtUsd(totalModelCallCostUsd),
          remarks: [totalExecutions > 1 && "in all scripts"],
        },
      ],
      cols,
      p,
    );
  }

  #chips({ cols, p, snap }: Frame): Line {
    const executions = this.#history.items;
    const shown = Math.min(executions.length, CHIPS);
    const first = Math.max(0, Math.min(this.#selected - 2, executions.length - shown));
    const chips = executions.slice(first, first + shown).map((run, k) => ({
      label: `${this.#number(snap, first + k)}${STATUS_SIGNS.get(run.status) ?? ""}`,
      on: first + k === this.#selected,
      click: () => this.#select(first + k),
    }));
    const bar = chipBar("Script", chips, cols, p);
    const { note } = this.#history;
    return note ? bar.add(p.warn(`  ${note}`)) : bar;
  }

  draw(frame: Frame): Row[] {
    const { snap, cols, p } = frame;
    const run = this.#current;
    if (!run)
      return [p.fg(p.bold("No script yet")), p.muted("  The calls of a codemode script appear here on one time line.")];
    const calls = callTable(cols, p, this.#extent / this.#zoom);
    const span = run.spans[this.#span.at(run.spans.length)];
    const { open, value, loading } = this.#detail;
    const below = [
      scriptGroup(
        `Script ${this.#number(snap, this.#selected)}`,
        run,
        snap.codemode.totalModelCallCostUsd,
        cols,
        p,
        calls.names,
      ),
    ];
    if (open) below.unshift(callGroup(span, loading ? null : value, cols, p, calls.names));
    return page(
      frame,
      [
        ...this.#tiles(snap, run, cols, p),
        "",
        ...(this.#history.items.length > 1 || this.#history.note ? [this.#chips(frame), ""] : []),
      ],
      {
        head: calls.head(this.#zoom > 1 ? `Calls, ${this.#zoom}× zoom` : "Calls"),
        items: run.spans,
        selection: this.#span,
        minimum: 4,
        empty: "It called neither tools nor models.",
        render: (item) => calls.row(item),
        click: (index) => {
          this.#span.index = index;
          this.#detail.open = true;
          this.#inspect();
        },
      },
      below,
    );
  }
}
