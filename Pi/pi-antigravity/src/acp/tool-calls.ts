import { bridgeTool, isBridgeServer } from "../agy/bridge-names.ts";
import type { JsonRecord } from "../kit/json.ts";
import { asNonEmptyString, asRecord, asString, field, finiteNumber, firstString, plainObject } from "../values.ts";
import type { AcpEditDiff, AcpToolCall, AcpToolCallUpdate } from "./types.ts";

export const SWARM_TOOLS: ReadonlySet<string> = new Set(["swarm", "post_message", "read_board", "swarm_wait"]);
/** What these start are conversations of their own. */
export const AGENT_TOOLS: ReadonlySet<string> = new Set(["invoke_subagent", "run_workflow"]);

/** AGY approved the call and then never made it. */
const NOT_MADE = "not_made";

export type CallState = "running" | "done" | "failed" | "not made";

export function callState(status = ""): CallState {
  const word = status.toLowerCase();
  if (word === NOT_MADE) return "not made";
  if (["pending", "in_progress", "started"].includes(word)) return "running";
  return word === "failed" || word === "error" ? "failed" : "done";
}

export const isActiveStatus = (status: string | undefined): boolean => callState(status) === "running";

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

function read(update: JsonRecord, given: string) {
  const id = asNonEmptyString(update.toolCallId);
  if (!id) return undefined;
  const rawOutput = extractRawOutputText(update.rawOutput);
  // It comes as a failure, which it is not; but the call is over, and nobody must wait for it.
  const status = given === "failed" && rawOutput?.includes("approved but never executed") ? NOT_MADE : given;
  const args = argumentsOf(update);
  const diffs = diffsIn(update.content);
  const output = textIn(update.content) ?? rawOutput ?? (status === "failed" ? "tool failed" : undefined);
  // AGY puts the conversation of an agent before the calls it hands on for it.
  const agentId = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):./i.exec(id)?.[1];
  return {
    toolCallId: id,
    status,
    args,
    ...field("title", asNonEmptyString(update.title)),
    ...(output === undefined || status === NOT_MADE ? {} : { output }),
    ...field("diffs", diffs.length > 0 && diffs),
    ...field("agentId", agentId),
    ...targetOf(update, args),
  };
}

export function parseToolCall(update: JsonRecord): AcpToolCall | undefined {
  const call = read(update, asNonEmptyString(update.status) ?? "pending");
  if (!call) return undefined;
  // A call that begins has no result; the text beside it is what AGY asks a person about it.
  if (isActiveStatus(call.status)) delete call.output;
  return { type: "tool_call", ...call, name: call.name ?? nameFromTitle(update) };
}

export function parseToolCallUpdate(update: JsonRecord): AcpToolCallUpdate | undefined {
  const news = read(update, asNonEmptyString(update.status) ?? "in_progress");
  if (!news) return undefined;
  const { args, ...rest } = news;
  return { type: "tool_call_update", ...rest, ...field("args", Object.keys(args).length > 0 && args) };
}
