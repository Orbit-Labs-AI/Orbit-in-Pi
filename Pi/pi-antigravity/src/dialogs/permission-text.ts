import { PATH_ARGUMENTS } from "../acp/tool-details.ts";
import type { AcpAutoReviewMeta, AcpPermissionRequest } from "../acp/types.ts";
import type { JsonRecord } from "../kit/json.ts";
import { firstField, plainObject, trimmedString } from "../values.ts";

const COMMAND_ARGUMENTS = ["CommandLine", "command", "cmd"];
const MAX_HEADLINE = 160;
/** The most lines of one side of an edit; a command is never shortened. */
const MAX_EDIT_LINES = 200;

/** Characters that draw nothing or move what is drawn: control, bidi and zero-width characters, blank fillers. */
const UNSEEN = /(?!\n|\t|\ufe0f)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

/** AGY's text with every character on show, so that none can hide a part of what the user approves. */
function visible(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(UNSEEN, (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`);
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function reviewLine({ decision, mode, trigger = {} }: AcpAutoReviewMeta): string {
  const reason = trimmedString(trigger.reason) ?? trimmedString(trigger.message);
  const named = [trimmedString(trigger.type), trimmedString(trigger.rule), reason].filter(Boolean).join(": ");
  const why = named || (Object.keys(trigger).length ? clip(JSON.stringify(trigger), 120) : "");
  const shownMode = trimmedString(mode) ? ` [${mode}]` : "";
  return `autoReview: ${trimmedString(decision) ?? "escalated"}${shownMode}${why && ` · ${why}`}`;
}

function editSide(text: unknown, sign: "-" | "+"): string[] {
  const lines = typeof text === "string" && text ? text.split("\n") : [];
  const missing = lines.length - MAX_EDIT_LINES;
  const shown = lines.slice(0, MAX_EDIT_LINES).map((line) => `  ${sign} ${line}`);
  return missing > 0 ? [...shown, `  ${sign} … ${missing} more lines`] : shown;
}

function editLines(content: readonly unknown[], target: string | undefined): string[] {
  const edits = content.map(plainObject).filter((item) => item?.type === "diff");
  return edits.flatMap((edit, index) => {
    const file = trimmedString(edit?.path);
    return [
      ...(edits.length > 1 ? [`edit ${index + 1} of ${edits.length}:`] : []),
      ...(file && file !== target ? [`diff: ${file}`] : []),
      ...editSide(edit?.oldText, "-"),
      ...editSide(edit?.newText, "+"),
    ];
  });
}

function otherArguments(args: JsonRecord): string[] {
  const others = Object.entries(args).filter(([name]) => !PATH_ARGUMENTS.includes(name));
  return others.length ? [`args: ${JSON.stringify(Object.fromEntries(others))}`] : [];
}

export function describeRequest({ toolCall = {}, autoReview }: AcpPermissionRequest): {
  headline: string;
  details: string;
} {
  const { args = {}, content = [] } = toolCall;
  const [command, target] = [firstField(args, COMMAND_ARGUMENTS), firstField(args, PATH_ARGUMENTS)];
  const name = trimmedString(toolCall.name);
  // AGY titles a command with the command itself, which stands below.
  const title = trimmedString(toolCall.title) === command ? undefined : trimmedString(toolCall.title);
  const asked = visible(title ?? name ?? "Tool action").replace(/\s+/g, " ");
  const tool = title && name && name !== title ? ` (${clip(visible(name), 60)})` : "";
  const edits = editLines(content, target);
  const lines = [
    ...(asked.length > MAX_HEADLINE ? [`title: ${title ?? name}`] : []),
    ...(autoReview ? [reviewLine(autoReview)] : []),
    ...(command ? [`command: ${command}`] : []),
    ...(target ? [`path: ${target}`] : []),
    ...edits,
    ...(command || edits.length ? [] : otherArguments(args)),
  ];
  return { headline: `AGY permission: ${clip(asked, MAX_HEADLINE)}${tool}`, details: visible(lines.join("\n")) };
}
