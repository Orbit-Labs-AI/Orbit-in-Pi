import { basename } from "node:path";
import { isActiveStatus, SWARM_TOOLS } from "../acp/tool-calls.ts";
import { PATH_ARGUMENTS } from "../acp/tool-details.ts";
import type { AcpEditDiff } from "../acp/types.ts";
import type { ToolCallEvent } from "../entries.ts";
import type { JsonRecord } from "../kit/json.ts";
import { firstField, trimmedString } from "../values.ts";
import { firstLine, joined, linesOf, type View } from "./view.ts";

const DELEGATION_TOOLS = ["invoke_subagent", "define_subagent", "manage_subagents", "send_message", "run_workflow"];
const OTHER_ARGUMENTS = ["toolSummary", "CommandLine", "command", "Query", "query", "url"];
const MAX_SUMMARY = 120;

/** The file a tool works on, else its own summary, its command, its query or its address. */
function general(args: JsonRecord): string | undefined {
  const file = firstField(args, PATH_ARGUMENTS);
  return file ? basename(file) : OTHER_ARGUMENTS.map((name) => firstLine(args[name])).find(Boolean);
}

/** What a call does, for the tools whose arguments say it in a way of their own. */
const SUMMARIES: Readonly<Record<string, (args: JsonRecord) => string | undefined>> = {
  swarm: (args) => joined(...["action", "name", "title"].map((name) => trimmedString(args[name]))) || general(args),
  post_message: ({ text }) => firstLine(text, MAX_SUMMARY),
  invoke_subagent: ({ Role, TypeName, Prompt }) => {
    const task = trimmedString(Prompt)?.replace(/^\*\*[^*\n]+\*\*:?\s*/, "");
    return [trimmedString(Role) ?? trimmedString(TypeName), firstLine(task, 100)].filter(Boolean).join(": ");
  },
  run_command: ({ CommandLine }) => {
    const command = firstLine(CommandLine, MAX_SUMMARY);
    return command && `$ ${command}`;
  },
  run_workflow: ({ Description, description, ScriptPath }) =>
    firstLine(Description ?? description ?? ScriptPath, MAX_SUMMARY),
};

const summaryOf = (name: string, args: JsonRecord): string | undefined =>
  (Object.hasOwn(SUMMARIES, name) ? SUMMARIES[name] : general)?.(args) || undefined;

const didFail = ({ status = "" }: ToolCallEvent): boolean => status === "failed" || status === "error";

function mark(event: ToolCallEvent, view: View): string {
  if (didFail(event)) return view.paint("error", "✗");
  return isActiveStatus(event.status) ? view.paint("accent", "…") : view.paint("success", "✓");
}

function badge(name: string, { artifactMeta }: ToolCallEvent): string {
  if (name === "exit_plan_mode" || artifactMeta?.requestFeedback) return "📋 ";
  if (artifactMeta) return "📄 ";
  if (SWARM_TOOLS.has(name)) return "🐝 ";
  return DELEGATION_TOOLS.includes(name) ? "⚡ " : "";
}

function detail(name: string, event: ToolCallEvent, edits: readonly AcpEditDiff[]): string | undefined {
  const { artifactMeta: artifact, args = {}, output, planText } = event;
  if (name === "exit_plan_mode") return firstLine(planText, MAX_SUMMARY) ?? "plan ready";
  const [first] = edits;
  const file = artifact?.path ?? first?.path;
  const about = file ? basename(file) : summaryOf(name, args);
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

export function toolCard(event: ToolCallEvent, view: View): string[] {
  const { name = "Antigravity", args = {}, artifactMeta: artifact, mcpServer, output, planText } = event;
  const edits = event.allDiffs?.length ? event.allDiffs : event.diff ? [event.diff] : [];
  const about = detail(name, event, edits);
  const reason = didFail(event) ? firstLine(output, MAX_SUMMARY) : undefined;
  const header = joined(
    mark(event, view),
    `${badge(name, event)}${view.title(name)}`,
    mcpServer && view.dim(`[${mcpServer}]`),
    artifact && `${view.paint("accent", "[artifact]")} ${view.dim("(/artifact)")}`,
    about && view.muted(about),
    reason && reason !== about && view.paint("error", `— ${reason}`),
  );
  return [
    header,
    ...view.details(
      () => (artifact?.summary ? [view.dim("Artifact:"), ...view.block(artifact.summary, "muted")] : []),
      () => (artifact?.path ? [view.dim(`Open: /agy artifact ${artifact.path}`)] : []),
      () => (planText ? [view.dim("Plan:"), ...view.block(planText, "toolOutput")] : []),
      () => (Object.keys(args).length && name !== "exit_plan_mode" ? view.json(args, "dim", "args: ") : []),
      () => view.block(edits.flatMap((edit) => editLines(edit, view))),
      () => (output ? view.block(output, "toolOutput") : []),
    ),
  ];
}
