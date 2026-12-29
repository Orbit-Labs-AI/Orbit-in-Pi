import type { JsonRecord } from "../kit/json.ts";
import { plainLine } from "../kit/text.ts";
import { asNonEmptyString, asNonNegInt, asRecord, asString, field, firstString, plainObject } from "../values.ts";
import { normalizeContentBlock } from "./decode.ts";
import { parseToolCall, parseToolCallUpdate } from "./tool-calls.ts";
import type { AcpAvailableCommand, AcpPlanEntry, AcpUpdateEvent } from "./types.ts";

type Parser = (update: JsonRecord) => AcpUpdateEvent | undefined;

const list = <T>(raw: unknown, read: (item: JsonRecord) => T | undefined): T[] =>
  (Array.isArray(raw) ? raw : []).flatMap((item) => read(asRecord(item)) ?? []);

/** A piece of AGY's thinking or answer; anything but text is a block of its own. */
const chunk =
  (type: "thought_delta" | "text_delta"): Parser =>
  (update) => {
    const content = asRecord(update.content);
    const meta = asRecord(update._meta);
    if ((asNonEmptyString(content.type) ?? "text") !== "text") {
      const block = normalizeContentBlock(content);
      return block && { type: "content_block", block };
    }
    return {
      type,
      delta: asString(content.text) ?? "",
      ...field("signature", firstString(content.signature, asRecord(content._meta).signature, meta.signature)),
      ...field("messageId", firstString(update.messageId, meta.messageId)),
    };
  };

function planEntry({ content, title, step, status, priority }: JsonRecord): AcpPlanEntry | undefined {
  const text = firstString(content, title, step);
  return text
    ? {
        content: text,
        ...field("status", asNonEmptyString(status)),
        ...field("priority", asNonEmptyString(priority)),
      }
    : undefined;
}

function command({ name, description, input }: JsonRecord): AcpAvailableCommand | undefined {
  const [called, hint] = [asNonEmptyString(name), asNonEmptyString(asRecord(input).hint)];
  return called && !/\s/.test(called) && plainLine(called) === called
    ? { name: called, ...field("description", asNonEmptyString(description)), ...(hint ? { input: { hint } } : {}) }
    : undefined;
}

const PARSERS: Readonly<Record<string, Parser>> = {
  agent_thought_chunk: chunk("thought_delta"),
  agent_message_chunk: chunk("text_delta"),
  user_message_chunk: () => ({ type: "user_chunk" }),
  usage_update: (update) => {
    const [used, size] = [asNonNegInt(update.used), asNonNegInt(update.size)];
    return used === undefined && size === undefined
      ? undefined
      : { type: "usage_update", used: used ?? 0, ...field("size", size) };
  },
  tool_call: parseToolCall,
  tool_call_update: parseToolCallUpdate,
  plan: ({ entries }) => ({ type: "plan_update", entries: list(entries, planEntry) }),
  available_commands_update: ({ availableCommands }) =>
    Array.isArray(availableCommands)
      ? { type: "available_commands", commands: list(availableCommands, command) }
      : undefined,
  current_mode_update: ({ currentModeId, mode }) => {
    const current = firstString(currentModeId, mode);
    return current ? { type: "mode_update", mode: current } : undefined;
  },
  // The connection keeps these itself: the options of a session, and its title.
  config_option_update: () => undefined,
  session_info_update: () => undefined,
};

/** A `session/update` as an event; one of a kind nobody here knows is kept as it came. */
export function parseAcpUpdate(raw: unknown): AcpUpdateEvent | undefined {
  const update = plainObject(raw);
  const kind = asNonEmptyString(update?.sessionUpdate);
  if (!update || !kind) return undefined;
  const parse = Object.hasOwn(PARSERS, kind) ? PARSERS[kind] : undefined;
  return parse ? parse(update) : { type: "unknown_update", sessionUpdate: kind, raw: update };
}
