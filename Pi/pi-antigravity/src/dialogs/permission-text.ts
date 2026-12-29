import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { PATH_ARGUMENTS } from "../acp/tool-details.ts";
import type { AcpAutoReviewMeta, AcpPermissionRequest, AcpPermissionToolCall } from "../acp/types.ts";
import type { JsonRecord } from "../kit/json.ts";
import { shorten } from "../kit/layout/cells.ts";
import { Reader } from "../kit/layout/reader.ts";
import { showPanel } from "../kit/layout/show.ts";
import { plainLine, plainText } from "../kit/text.ts";
import { asRecord, asString, plainObject, trimmedString } from "../values.ts";

const COMMAND_ARGUMENTS = ["CommandLine", "command", "cmd"];

/** Characters that draw nothing or move what is drawn: control, bidi and zero-width characters, blank fillers. */
const UNSEEN = /(?!\n|\t|\ufe0f)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

function visible(text: string): string {
  return plainText(text.replace(UNSEEN, (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`));
}

function reviewLine({ decision, mode, trigger = {} }: AcpAutoReviewMeta): string {
  const reason = trimmedString(trigger.reason) ?? trimmedString(trigger.message);
  const named = [trimmedString(trigger.type), trimmedString(trigger.rule), reason].filter(Boolean).join(": ");
  const why = named || (Object.keys(trigger).length ? JSON.stringify(trigger) : "");
  const shownMode = trimmedString(mode) ? ` [${mode}]` : "";
  return `autoReview: ${trimmedString(decision) ?? "escalated"}${shownMode}${why && ` · ${why}`}`;
}

function editSide(text: unknown, sign: "-" | "+"): string[] {
  return typeof text === "string" && text ? [`  ${sign} ${text.replaceAll("\n", `\n  ${sign} `)}`] : [];
}

function contentLines({ content = [], locations = [] }: AcpPermissionToolCall, target?: string): string[] {
  const edits = content.map(asRecord).filter((item) => item.type === "diff");
  const lines = locations.flatMap((location) => {
    const { path, line } = asRecord(location);
    if (typeof path !== "string" || (path === target && line === undefined)) return [];
    return [`location: ${path}${typeof line === "number" ? `:${line}` : ""}`];
  });
  for (const item of content) {
    const block = asRecord(item);
    const text = asString(block.type === "content" ? asRecord(block.content).text : block.text);
    if (text) lines.push(text);
  }
  for (const [index, { path, oldText, newText }] of edits.entries()) {
    if (edits.length > 1) lines.push(`edit ${index + 1} of ${edits.length}:`);
    if (typeof path === "string" && path !== target) lines.push(`diff: ${path}`);
    lines.push(...editSide(oldText, "-"), ...editSide(newText, "+"));
  }
  return lines;
}

function take(args: JsonRecord, keys: readonly string[]): string | undefined {
  const key = keys.find((name) => typeof args[name] === "string");
  if (!key) return undefined;
  const value = asString(args[key]);
  delete args[key];
  return value;
}

function describeRequest({ toolCall = {}, autoReview }: AcpPermissionRequest): {
  headline: string;
  details: string;
} {
  const { rawInput } = toolCall;
  const args = { ...toolCall.args };
  const command = take(args, COMMAND_ARGUMENTS);
  const target = take(args, PATH_ARGUMENTS);
  const name = trimmedString(toolCall.name);
  const title =
    toolCall.title === command || (toolCall.hasAlternateInput && command !== undefined)
      ? undefined
      : trimmedString(toolCall.title);
  const asked = title ?? name ?? toolCall.kind ?? "Tool action";
  const tool = title && name && name !== title ? ` (${name})` : "";
  const lines = [
    ...(autoReview ? [reviewLine(autoReview)] : []),
    ...(command === undefined ? [] : [`command: ${command}`]),
    ...(target === undefined ? [] : [`path: ${target}`]),
    ...(Object.keys(args).length ? [`args: ${JSON.stringify(args)}`] : []),
    ...(rawInput !== undefined && !plainObject(rawInput) ? [`input: ${JSON.stringify(rawInput)}`] : []),
    ...contentLines(toolCall, target),
  ];
  const kind = toolCall.kind && toolCall.kind !== asked ? ` · ${toolCall.kind}` : "";
  return { headline: visible(`${asked}${tool}${kind}`), details: visible(lines.join("\n")) };
}

export function reviewPermission(
  ui: ExtensionUIContext,
  request: AcpPermissionRequest,
  source: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const { headline, details } = describeRequest(request);
  const title = "AGY permission";
  const scopes = request.options.map(({ optionId, name, kind }, index) => {
    const label = plainLine(name ?? "").trim() || plainLine(kind || optionId || "");
    const full = kind?.endsWith("_always") ? `${label} (remember)` : label;
    return {
      optionId,
      key: String(index + 1),
      full,
      label: shorten(full, 16),
      rank: kind?.endsWith("_always") ? 1 : 0,
      afterReading: kind !== "reject_once",
    };
  });
  const offered = scopes.some(({ full, label, rank }) => rank || full !== label)
    ? scopes.map(({ key, full }) => `${key}. ${full}`)
    : [];
  const head = [source];
  const body = [headline, ...offered, details].filter(Boolean).join("\n");
  return showPanel<string>(
    ui,
    (panel) => {
      const actions = scopes.map(({ optionId, key, label, rank, afterReading }) => ({
        key,
        label,
        rank,
        afterReading,
        run: () => panel.close(optionId),
      }));
      return new Reader(() => ({ title, head, body, actions, leave: "decline" }));
    },
    { signal, blocked: { kind: "permission", message: title } },
  );
}
