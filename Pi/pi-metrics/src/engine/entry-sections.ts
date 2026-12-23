import type { AssistantMessage, SystemMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { blocksOf, contentText, entryTime, estimatedTokens, prettyJson } from "../content.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import type { Sessions } from "../pi-view.ts";
import type { InspectorSection, TurnInspection } from "../protocol/inspection.ts";
import type { TurnSummary } from "../protocol/snapshot.ts";

type Message = Extract<SessionEntry, { type: "message" }>["message"];
type ToolResult = Extract<Message, { role: "toolResult" }>;

const LONG = 1200;

function section(
  kind: InspectorSection["kind"],
  title: string,
  badge: string,
  content: string,
  collapsedByDefault = false,
): InspectorSection {
  const { length } = content;
  return { kind, title, badge, tokens: estimatedTokens(length), rawChars: length, content, collapsedByDefault };
}

function toolResult({ toolName, isError, content }: ToolResult, fold: boolean): InspectorSection {
  const text = contentText(content);
  const badge = isError ? "error" : toolName;
  return section("tool_result", `Tool Result: ${toolName}`, badge, text, fold && text.length > LONG);
}

/** What the tools a reply called answered, up to the next message of the user or the model. */
function answersTo(entryId: string, calls: ReadonlySet<unknown>, sessions: Sessions): InspectorSection[] {
  const branch = sessions.getBranch();
  const after = branch.slice(branch.findIndex(({ id }) => id === entryId) + 1);
  const answers: InspectorSection[] = [];
  for (const entry of after) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role === "assistant" || message.role === "user") break;
    if (message.role === "toolResult" && calls.has(message.toolCallId)) answers.push(toolResult(message, true));
  }
  return answers;
}

function replyPart({ type, thinking, text, name, arguments: args }: JsonRecord): InspectorSection[] {
  if (type === "thinking" && typeof thinking === "string")
    return [section("thinking", "Reasoning / Thinking", "thinking", thinking, true)];
  if (type === "text" && typeof text === "string") return [section("assistant", "Assistant Response", "text", text)];
  if (type !== "toolCall") return [];
  const tool = typeof name === "string" ? name : undefined;
  return [section("tool_call", `Tool Call: ${tool ?? "tool"}`, tool ?? "toolCall", prettyJson(args ?? {}))];
}

function replySections({ content }: AssistantMessage, entryId: string, sessions: Sessions): InspectorSection[] {
  const blocks = blocksOf(content);
  const calls = new Set(blocks.filter(({ type }) => type === "toolCall").map(({ id }) => id));
  return [...blocks.flatMap(replyPart), ...(calls.size ? answersTo(entryId, calls, sessions) : [])];
}

const namesOf = (tools: unknown): string[] =>
  blocksOf(tools).flatMap(({ name }) => (typeof name === "string" ? name : []));

const sectionsOf = ({ sections }: SystemMessage): [string, unknown][] =>
  Object.entries(isRecord(sections) ? sections : {});

function systemSections(message: SystemMessage): InspectorSection[] {
  const text = contentText(message.content);
  const added = namesOf(message.toolsAdded);
  const removed = namesOf(message.toolsRemoved);
  return [
    ...(text ? [section("system", "System Instructions", "system", text)] : []),
    ...sectionsOf(message).flatMap(([name, value]) => {
      if (value === null) return section("system", `Section removed: ${name}`, name, "");
      return typeof value === "string" ? section("system", `Section: ${name}`, name, value, value.length > LONG) : [];
    }),
    ...(added.length ? [section("system", "Tools added", "tools", added.join("\n"))] : []),
    ...(removed.length ? [section("system", "Tools removed", "tools", removed.join("\n"))] : []),
  ];
}

export function systemPreview(message: SystemMessage): string {
  const added = namesOf(message.toolsAdded).length;
  const removed = namesOf(message.toolsRemoved).length;
  const parts = [
    ...(contentText(message.content) ? ["instructions"] : []),
    ...sectionsOf(message).map(([name, value]) => (value === null ? `${name} removed` : name)),
    ...(added ? [`+${added} tools`] : []),
    ...(removed ? [`−${removed} tools`] : []),
  ];
  return `System: ${parts.join(", ") || "unchanged"}`;
}

function messageSections(message: Message, entryId: string, sessions: Sessions): InspectorSection[] {
  switch (message.role) {
    case "system":
      return systemSections(message);
    case "user":
      return [section("user", "User Prompt", "user", contentText(message.content))];
    case "bashExecution": {
      const { command, output, excludeFromContext } = message;
      const title = `Bash Execution${excludeFromContext ? " (excluded)" : ""}`;
      return [section("harness", title, "bash", `$ ${command ?? ""}\n${output ?? ""}`)];
    }
    case "toolResult":
      return [toolResult(message, false)];
    case "assistant":
      return replySections(message, entryId, sessions);
    default:
      return [];
  }
}

export function entrySections(entry: SessionEntry, sessions: Sessions): InspectorSection[] {
  switch (entry.type) {
    case "compaction":
      return [section("summary", "Compaction Summary", entry.type, entry.summary ?? "")];
    case "branch_summary":
      return [section("summary", "Branch Summary", entry.type, entry.summary ?? "")];
    case "custom_message": {
      const type = entry.customType ?? "custom";
      return [section("harness", `Harness Custom Message (${type})`, type, contentText(entry.content))];
    }
    case "message":
      return messageSections(entry.message, entry.id, sessions);
    default:
      return [];
  }
}

/** What is known of an entry besides its text; an entry without a turn has only its time. */
export function turnFacts(
  turn: TurnSummary | undefined,
  entry: SessionEntry,
): Omit<TurnInspection, "entryId" | "sections"> {
  return {
    turnIndex: turn?.turnIndex ?? 0,
    role: turn?.role ?? entry.type,
    timestampMs: turn?.timestampMs ?? entryTime(entry),
    model: turn?.model ?? null,
    stopReason: turn?.stopReason ?? null,
    costUsd: turn?.costUsd ?? 0,
    equivalentCost: turn?.equivalentCost,
    ttftMs: turn?.ttftMs ?? null,
    streamMs: turn?.streamMs ?? null,
    effTps: turn?.effTps ?? null,
    tokens: turn?.tokens ?? { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  };
}
