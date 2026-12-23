import type { CodemodeSpanSummary } from "../protocol/snapshot.ts";
import { field, padCells } from "./cells.ts";
import { Table } from "./columns.ts";
import { fmtMs, fmtUsd } from "./format.ts";
import { mark, type Mark, type Palette } from "./palette.ts";

/** The sign of a call: how it stands, or whether a tool or a model works. */
function signOf({ status, kind }: CodemodeSpanSummary): Mark {
  if (status === "running") return ["accent", "●"];
  if (status !== "ok") return ["warn", "✕"];
  return ["muted", kind === "modelCall" ? "✦" : "⚙"];
}

/** What was called, and with a model which one. */
function callName(span: CodemodeSpanSummary, p: Palette): string {
  const name = p.fg2(field(span, span.name.replace(/^models\./, "")));
  const model = span.kind === "modelCall" && span.model?.split("/").at(-1);
  return model ? `${name}  ${p.muted(field(span, model))}` : name;
}

/** When a call ran. One that still does has no end yet. */
function drawCall(span: CodemodeSpanSummary, spanMs: number, width: number, p: Palette): string {
  if (span.startOffsetMs === null) return p.muted("began at an unknown time");
  const start = Math.max(0, span.startOffsetMs);
  const end = Math.max(start, span.endOffsetMs ?? start + span.durationMs);
  const from = Math.min(width - 1, Math.floor((start / spanMs) * width));
  const to = Math.min(width, Math.max(from + 1, Math.ceil((end / spanMs) * width)));
  const line = "━".repeat(to - from);
  const running = span.status === "running";
  const drawn = running ? p.accent(line.slice(0, -1) + "▸") : p[span.status === "ok" ? "fg2" : "warn"](line);
  return p.faint("─".repeat(from)) + drawn + p.faint("─".repeat(width - to));
}

function axis(spanMs: number, width: number): string {
  const [middle, end] = [fmtMs(spanMs / 2), fmtMs(spanMs)];
  if (width < 24) return "0" + padCells(end, width - 1, "right");
  const half = Math.floor(width / 2);
  return padCells("0", half) + padCells(middle, width - half - end.length) + end;
}

/** The calls of a script on one time line, `spanMs` long. */
export function callTable(cols: number, p: Palette, spanMs: number) {
  const table = new Table<CodemodeSpanSummary>(cols, p, 36, [
    { head: "time", width: 9, cell: ({ durationMs }) => p.fg(fmtMs(durationMs)) },
    { head: (width) => axis(spanMs, width), cell: (span, width) => drawCall(span, spanMs, width, p) },
    { head: "cost", width: 9, from: 56, cell: ({ costUsd }) => (costUsd ? p.fg(fmtUsd(costUsd)) : "") },
  ]);
  return {
    head: (title: string): string => table.head(title),
    row: (span: CodemodeSpanSummary): string => table.row(`${mark(p, signOf(span))} ${callName(span, p)}`, span),
    names: table.names,
  };
}
