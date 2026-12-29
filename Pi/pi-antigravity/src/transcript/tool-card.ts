import { basename } from "node:path";
import { callState } from "../acp/tool-calls.ts";
import { toolSummary } from "../acp/tool-details.ts";
import type { AcpEditDiff } from "../acp/types.ts";
import { AGY, type ToolCallEvent } from "../entries.ts";
import { firstLine, joined, linesOf } from "../text/lines.ts";
import { indented, marked, type Part } from "./card.ts";
import { callSign } from "./message-card.ts";
import { nameOf } from "./speakers.ts";
import type { View } from "./view.ts";

const MAX_SUMMARY = 120;

function detail(name: string, event: ToolCallEvent, edits: readonly AcpEditDiff[]): string | undefined {
  const { artifactMeta: artifact, args = {}, output, planText } = event;
  if (name === "exit_plan_mode") return firstLine(planText, MAX_SUMMARY) ?? "plan ready";
  const [first] = edits;
  const file = artifact?.path ?? first?.path;
  const about = file ? basename(file) : toolSummary(name, args);
  if (artifact) return [about, artifact.requestFeedback && "review requested"].filter(Boolean).join(" · ");
  if (edits.length > 1) return `${about} (+${edits.length - 1} files)`;
  return about ?? firstLine(output, MAX_SUMMARY);
}

function editLines({ path, oldText = "", newText }: AcpEditDiff, view: View): string[] {
  return [
    view.dim(`--- ${path}`),
    ...(oldText ? linesOf(oldText).map((line) => view.paint("toolDiffRemoved", `- ${line}`)) : []),
    ...linesOf(newText).map((line) => view.paint("toolDiffAdded", `+ ${line}`)),
  ];
}

export function toolCard(event: ToolCallEvent, view: View): Part[] {
  const { name = "Antigravity", args = {}, artifactMeta: artifact, mcpServer, output, planText } = event;
  const { from = { name: AGY } } = event;
  const edits = event.allDiffs?.length ? event.allDiffs : event.diff ? [event.diff] : [];
  const about = detail(name, event, edits);
  const state = callState(event.status);
  const reason = state === "failed" ? firstLine(output, MAX_SUMMARY) : undefined;
  const header = joined(
    `${nameOf(from, view)} `,
    view.title(name),
    mcpServer && view.dim(`[${mcpServer}]`),
    artifact && `${view.paint("accent", "[artifact]")} ${view.dim("(/artifact)")}`,
    about && view.muted(about),
    reason && reason !== about && view.paint("error", `— ${reason}`),
  );
  const rows = view.details(
    () => (artifact?.summary ? [view.dim("Artifact:"), ...view.block(artifact.summary, "muted")] : []),
    () => (artifact?.path ? [view.dim(`Open: /agy artifact ${artifact.path}`)] : []),
    () => (planText ? [view.dim("Plan:"), ...view.block(planText, "toolOutput")] : []),
    () => (Object.keys(args).length && name !== "exit_plan_mode" ? view.json(args, "dim", "args: ") : []),
    () => view.block(edits.flatMap((edit) => editLines(edit, view))),
    () => (output ? view.block(output, "toolOutput") : []),
  );
  return [marked(callSign(state, view), header), ...rows.map((row) => indented(row))];
}
