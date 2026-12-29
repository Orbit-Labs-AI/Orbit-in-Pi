import { BRIDGE_SERVER, bridgeTool, isBridgeServer } from "../agy/bridge-names.ts";
import type { JsonRecord } from "../kit/json.ts";
import {
  asNonEmptyString,
  asRecord,
  asString,
  field,
  finiteNumber,
  firstString,
  plainObject,
  trimmedString,
} from "../values.ts";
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

const SERVER_ARGUMENTS = ["ServerName", "serverName", "server_name", "server", "mcpServer"];

/** The gate and the transcript both need the outer MCP target. Inner arguments and titles belong to the tool. */
export function mcpTarget(
  call: { name?: unknown; kind?: unknown; _meta?: unknown },
  args: JsonRecord = {},
): CallTarget | undefined {
  const name = trimmedString(call.name);
  const { server, tool } = asRecord(asRecord(call._meta).mcp);
  const named = trimmedString(server);
  const wrapped =
    /^(?:call_mcp_tool|mcp_tool)$/i.test(name ?? "") || (!name && asString(call.kind)?.toLowerCase() === "mcp");
  const servers = wrapped
    ? SERVER_ARGUMENTS.filter((key) => Object.hasOwn(args, key)).map((key) => trimmedString(args[key]))
    : [];
  const declared = bridgeTool(name);
  const serverInName =
    declared || isBridgeServer(name)
      ? BRIDGE_SERVER
      : (/^mcp_([A-Za-z0-9_-]+?)_.+$/i.exec(name ?? "")?.[1] ?? /^([^:/]+)[:/].+$/.exec(name ?? "")?.[1]);
  const mcpServer = servers[0] ?? named ?? serverInName;
  if (!wrapped && !mcpServer) return undefined;
  const inner =
    (wrapped && firstString(args.ToolName, args.toolName, args.tool_name)) ||
    declared ||
    (named && asNonEmptyString(tool));
  return {
    ...field("name", inner),
    ...field("mcpServer", mcpServer),
    ...(isBridgeServer(mcpServer) && servers.every(isBridgeServer) ? { isBridgeCall: true } : {}),
  };
}

/** A call without a name has it in its title, such as "Running make", or is known by its kind. */
function nameFromTitle({ title, kind }: JsonRecord): string {
  const named = /(?:Run|Running|MCP Tool)\s+([A-Za-z_][\w.-]*)/i.exec(asString(title) ?? "")?.[1];
  return named ?? asNonEmptyString(kind) ?? "tool";
}

function read(update: JsonRecord, given: string) {
  const id = asNonEmptyString(update.toolCallId);
  if (!id) return undefined;
  const rawOutput = extractRawOutputText(update.rawOutput);
  // It comes as a failure, which it is not; but the call is over, and nobody must wait for it.
  const status = given === "failed" && rawOutput?.includes("approved but never executed") ? NOT_MADE : given;
  const envelope = asRecord(update.rawInput ?? update.args);
  const args = plainObject(envelope.arguments) ?? envelope;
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
    ...field("name", asNonEmptyString(update.name)),
    ...mcpTarget(update, envelope),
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
