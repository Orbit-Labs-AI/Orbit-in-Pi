import type { JsonRecord } from "../kit/json.ts";
import { asNonEmptyString, asRecord, asString, plainObject, stringFields, trimmedString } from "../values.ts";
import type {
  AcpAutoReviewMeta,
  AcpContentBlock,
  AcpPermissionOption,
  AcpPermissionRequest,
  AcpPermissionToolCall,
} from "./types.ts";

/** AGY's own additions to the protocol, in `_meta.antigravity`. */
export function antigravityMeta(payload: unknown): JsonRecord | undefined {
  return plainObject(plainObject(plainObject(payload)?._meta)?.antigravity);
}

interface SessionResult {
  readonly sessionId?: string;
  readonly configOptions?: unknown;
  /** The subscription of the account, such as "Google AI Ultra". */
  readonly planTier?: string;
}

export function decodeSessionResult(raw: unknown): SessionResult {
  const result = plainObject(raw);
  const sessionId = asNonEmptyString(result?.sessionId);
  const planTier = trimmedString(plainObject(antigravityMeta(result)?.tier)?.name);
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(result?.configOptions === undefined ? {} : { configOptions: result.configOptions }),
    ...(planTier ? { planTier } : {}),
  };
}

/** AGY leaves an empty stop reason out, a normal end; anything but an object or a text reason is no completion. */
export function decodePromptResult(raw: unknown): { stopReason: string; usage?: unknown } {
  const result = plainObject(raw);
  const { stopReason = "end_turn", usage } = result ?? {};
  if (!result || typeof stopReason !== "string") return { stopReason: "malformed" };
  return { stopReason, ...(usage === undefined ? {} : { usage }) };
}

export function decodeSessionNotification(params: unknown): { sessionId?: string; update?: JsonRecord } {
  const record = plainObject(params);
  const sessionId = asString(record?.sessionId);
  const update = plainObject(record?.update);
  return { ...(sessionId ? { sessionId } : {}), ...(update ? { update } : {}) };
}

export function sessionTitle(update: JsonRecord | undefined): string | undefined {
  return update?.sessionUpdate === "session_info_update" ? trimmedString(update.title) : undefined;
}

/** A content block with every field AGY gave it, also those nobody here knows. */
export function normalizeContentBlock(raw: unknown): AcpContentBlock | undefined {
  const record = plainObject(raw);
  if (!record) return undefined;
  if (asNonEmptyString(record.type)) return record as AcpContentBlock;
  const text = asString(record.text);
  return text === undefined ? { type: "unknown", ...record } : { type: "text", text };
}

function permissionToolCall(raw: JsonRecord): AcpPermissionToolCall {
  // PreToolUse can replace the arguments. ACP rawInput is the action for which AGY asks now.
  const args = plainObject(raw.rawInput === undefined ? raw.args : raw.rawInput);
  return {
    ...stringFields(raw, ["toolCallId", "name", "title", "kind"]),
    ...(args ? { args } : {}),
    ...(raw.rawInput === undefined ? {} : { rawInput: raw.rawInput }),
    ...(raw.rawInput !== undefined && raw.args !== undefined ? { hasAlternateInput: true } : {}),
    ...(Array.isArray(raw.content) ? { content: raw.content } : {}),
    ...(Array.isArray(raw.locations) ? { locations: raw.locations } : {}),
  };
}

/** AGY has put its verdict into the request's metadata, the request itself and the tool call's metadata. */
function autoReviewOf(request: JsonRecord, toolCall: JsonRecord | undefined): AcpAutoReviewMeta | undefined {
  const places = [antigravityMeta(request)?.autoReview, request.autoReview, antigravityMeta(toolCall)?.autoReview];
  const raw = places.map(plainObject).find(Boolean);
  const trigger = plainObject(raw?.trigger);
  return raw && { ...stringFields(raw, ["decision", "mode"]), ...(trigger ? { trigger } : {}) };
}

export function parsePermissionRequest(raw: unknown): AcpPermissionRequest {
  const request = asRecord(raw);
  const sessionId = asNonEmptyString(request.sessionId);
  const options: AcpPermissionOption[] = (Array.isArray(request.options) ? request.options : []).flatMap((item) => {
    const option = plainObject(item);
    return option ? [stringFields(option, ["optionId", "kind", "name"])] : [];
  });
  const toolCall = plainObject(request.toolCall);
  const autoReview = autoReviewOf(request, toolCall);
  return {
    ...(sessionId ? { sessionId } : {}),
    options,
    ...(toolCall ? { toolCall: permissionToolCall(toolCall) } : {}),
    ...(autoReview ? { autoReview } : {}),
  };
}
