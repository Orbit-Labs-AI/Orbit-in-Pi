import { bridgeTool, isBridgeServer } from "../agy/bridge-names.ts";
import type { JsonRecord } from "../kit/json.ts";
import { asNonEmptyString, asRecord, asString, field, finiteNumber, firstString, plainObject } from "../values.ts";
import type { AcpEditDiff, AcpToolCall, AcpToolCallUpdate } from "./types.ts";

export const SWARM_TOOLS: ReadonlySet<string> = new Set(["swarm", "post_message", "read_board", "swarm_wait"]);

export function isActiveStatus(status: string | undefined): boolean {
  return ["pending", "in_progress", "started"].includes(status?.toLowerCase() ?? "");
}

const items = (content: unknown): JsonRecord[] => (Array.isArray(content) ? content.map(asRecord) : []);

function diffsIn(content: unknown): AcpEditDiff[] {
  return items(content).flatMap(({ type, path, oldText, newText }) => {
    const [file, before, after] = [asNonEmptyString(path), asString(oldText), asString(newText)];
    if (type !== "diff" || !file || after === undefined) return [];
    return [{ path: file, ...(before === undefined ? {} : { oldText: before }), newText: after }];
  });
}

function textIn(content: unknown): string | undefined {
  const texts = items(content)
    .filter(({ type }) => type !== "diff")
    .map((entry) => asString(asRecord((entry.type === "content" && entry.content) || entry).text));
  return texts.filter(Boolean).join("\n") || undefined;
}

/** A command's result names its exit code, unless the text does already. */
function resultText(result: JsonRecord): string | undefined {
  const { output, error, message, result: value, text } = result;
  const said = [output, error, message, value, text].map(asString).find((part) => part !== undefined);
  const exit = finiteNumber(result.exit_code) ?? finiteNumber(result.exitCode);
  if (!said && exit !== undefined) return `Command exited with code ${exit}`;
  if (!said || !exit || /\bexit(?:ed)?\b.*\bcode\b/i.test(said)) return said;
  return `${said.trimEnd()}\n[exit code ${exit}]`;
}

/** `rawOutput` as text: AGY sends a string, a result object, or whatever a tool gave. */
function extractRawOutputText(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "object") return String(raw);
  const text = resultText(asRecord(raw));
  if (text !== undefined) return text;
  const json = JSON.stringify(raw);
  return json === "{}" ? undefined : json;
}

interface CallTarget {
  readonly name?: string;
  readonly mcpServer?: string;
  readonly isBridgeCall?: true;
}

/** Which tool a call is for: AGY reaches MCP tools under a declared name, through a wrapper, or names them in `_meta`. */
function targetOf(update: JsonRecord, args: JsonRecord): CallTarget {
  const name = asNonEmptyString(update.name);
  const { server, tool } = asRecord(asRecord(update._meta).mcp);
  const named = asNonEmptyString(server);
  const wrapped = name === "call_mcp_tool";
  const mcpServer =
    (wrapped && firstString(args.ServerName, args.serverName, args.server_name)) ||
    named ||
    (bridgeTool(name) ? "pi-bridge" : /^mcp_([A-Za-z0-9_-]+?)_.+$/.exec(name ?? "")?.[1]);
  const inner =
    (wrapped && firstString(args.ToolName, args.toolName, args.tool_name)) ||
    bridgeTool(name) ||
    (named && asNonEmptyString(tool));
  return {
    ...field("name", inner ?? name),
    ...field("mcpServer", mcpServer),
    ...(isBridgeServer(mcpServer) ? { isBridgeCall: true } : {}),
  };
}

/** A call without a name has it in its title, such as "Running make", or is known by its kind. */
function nameFromTitle({ title, kind }: JsonRecord): string {
  const named = /(?:Run|Running|MCP Tool)\s+([A-Za-z_][\w.-]*)/i.exec(asString(title) ?? "")?.[1];
  return named ?? asNonEmptyString(kind) ?? "tool";
}

function argumentsOf({ rawInput, args }: JsonRecord): JsonRecord {
  const given = asRecord(rawInput ?? args);
  return plainObject(given.arguments) ?? given;
}

export function parseToolCall(update: JsonRecord): AcpToolCall | undefined {
  const toolCallId = asNonEmptyString(update.toolCallId);
  if (!toolCallId) return undefined;
  const args = argumentsOf(update);
  const diffs = diffsIn(update.content);
  const target = targetOf(update, args);
  return {
    type: "tool_call",
    toolCallId,
    status: asNonEmptyString(update.status) ?? "pending",
    args,
    ...field("title", asNonEmptyString(update.title)),
    ...field("diffs", diffs.length > 0 && diffs),
    ...target,
    name: target.name ?? nameFromTitle(update),
  };
}

export function parseToolCallUpdate(update: JsonRecord): AcpToolCallUpdate | undefined {
  const toolCallId = asNonEmptyString(update.toolCallId);
  const status = asNonEmptyString(update.status) ?? "in_progress";
  const rawOutput = extractRawOutputText(update.rawOutput);
  // AGY reports a call it approved and then never made as a failure of its own.
  if (!toolCallId || (status === "failed" && rawOutput?.includes("approved but never executed"))) return undefined;
  const args = argumentsOf(update);
  const diffs = diffsIn(update.content);
  const output = textIn(update.content) ?? rawOutput ?? (status === "failed" ? "tool failed" : undefined);
  return {
    type: "tool_call_update",
    toolCallId,
    status,
    ...field("title", asNonEmptyString(update.title)),
    ...field("args", Object.keys(args).length > 0 && args),
    ...(output === undefined ? {} : { output }),
    ...field("diffs", diffs.length > 0 && diffs),
    ...targetOf(update, args),
  };
}
