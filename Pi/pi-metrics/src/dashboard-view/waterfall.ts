import { clean } from "../format.ts";
import type { Column } from "../kit/layout/columns.ts";
import type { Look } from "../kit/layout/look.ts";
import type { CodemodeExecutionSummary, CodemodeSpanSummary } from "../protocol/snapshot.ts";
import type { Color, Mark } from "./colors.ts";
import { fmtMs, fmtUsd } from "./format.ts";
import { paintBar } from "./meters.ts";

/** The script itself, or a call in it. */
export interface Call {
  readonly id: string;
  readonly name: string;
  readonly run: CodemodeExecutionSummary;
  readonly span?: CodemodeSpanSummary;
}

/** The part of the time line on show, in milliseconds from the start of the script. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

type Status = CodemodeSpanSummary["status"];

const statusOf = ({ run, span }: Call): Status => span?.status ?? run.status;

export const colorOf = (call: Call): Color => {
  const status = statusOf(call);
  return status === "running" ? "accent" : status === "ok" ? "text" : "warning";
};

/** How a call stands, or whether a script, a tool or a model works. */
function signOf(call: Call): Mark {
  const status = statusOf(call);
  if (status === "running") return ["accent", "●"];
  if (status !== "ok") return ["warning", "✕"];
  return ["muted", call.span ? (call.span.kind === "modelCall" ? "✦" : "⚙") : "▣"];
}

/** What was called, and with a model which one. */
export function callName({ name, span }: Call): string {
  const model = span?.kind === "modelCall" ? span.model?.split("/").at(-1) : undefined;
  return clean(`${name.replace(/^models\./, "")}${model ? ` ${model}` : ""}`);
}

/** How far the calls of a script reach. */
export function extentOf({ wallMs, spans }: CodemodeExecutionSummary): number {
  const ends = spans.map(
    ({ startOffsetMs, endOffsetMs, durationMs }) => endOffsetMs ?? (startOffsetMs ?? 0) + durationMs,
  );
  return Math.max(1, wallMs, ...ends);
}

/** When a call ran, thick on the thin line of the script. One that still does has no end yet. */
function timeLine(call: Call, { from, to }: Span, width: number): string {
  const { run, span } = call;
  const start = span ? span.startOffsetMs : 0;
  if (start === null) return "";
  const end = Math.max(start, span?.endOffsetMs ?? start + (span?.durationMs ?? run.wallMs));
  const at = (ms: number): number => ((ms - from) / (to - from)) * width;
  const first = Math.max(0, Math.min(width - 1, Math.floor(at(start))));
  const last = Math.max(first + 1, Math.min(width, Math.ceil(at(end))));
  if (end < from || start > to) return "─".repeat(width);
  const line = "━".repeat(last - first);
  const drawn = statusOf(call) === "running" ? `${line.slice(0, -1)}▸` : line;
  return "─".repeat(first) + drawn + "─".repeat(width - last);
}

export function callColumns(look: Look, shown: () => Span): Column<Call>[] {
  return [
    { head: "", cell: (call) => signOf(call)[1], paint: (text, call) => look.fg(signOf(call)[0], text) },
    { head: "calls", min: 14, lines: 2, cell: (call) => (call.span ? `  ${callName(call)}` : callName(call)) },
    {
      head: "time",
      align: "right",
      cell: ({ run, span }) => fmtMs(span ? span.durationMs : run.wallMs),
    },
    {
      get head() {
        const { from, to } = shown();
        return `${from ? fmtMs(from) : "0"} to ${fmtMs(to)}`;
      },
      fill: 100,
      min: 16,
      rank: 2,
      cell: (call, width) => timeLine(call, shown(), width),
      paint: (text, call) =>
        paintBar(text, look, colorOf(call) === "text" ? "text" : (colorOf(call) as "accent" | "warning")),
    },
    {
      head: "cost",
      align: "right",
      rank: 1,
      cell: ({ run, span }) => {
        const cost = span ? span.costUsd : run.costUsd;
        return cost ? fmtUsd(cost) : "";
      },
    },
  ];
}
