import { callState } from "../acp/tool-calls.ts";
import {
  AGY,
  BACKGROUND_TRANSCRIPT_PREFIX,
  steerPrefixOf,
  YOU,
  type BackgroundDetails,
  type SteerDetails,
  type SteerEntry,
} from "../entries.ts";
import { textOf } from "../history/messages.ts";
import { plural } from "../kit/text.ts";
import { linesOf } from "../text/lines.ts";
import { indented, type Part } from "./card.ts";
import { callsOf, head, timeOf } from "./message-card.ts";
import type { View } from "./view.ts";

const STEER_ROWS = 4;
const REPLY_ROWS = 12;

/** What the user said, without the mark that tells AGY has it already. */
function steerText(stored: string): string {
  const prefix = steerPrefixOf(stored);
  return prefix
    ? stored
        .trimStart()
        .slice(prefix.length)
        .replace(/^\r?\n|^[^\S\n]+/, "")
    : stored;
}

type Steer = Partial<SteerEntry & Pick<SteerDetails, "to" | "timestamp">>;

export function steerCard({ text = "", imageCount = 0, to = AGY, timestamp }: Steer = {}, view: View): Part[] {
  const said = steerText(text).trim();
  const images = imageCount ? `+${plural(imageCount, "image")}` : "";
  return [
    ...head({ from: { name: YOU }, to: [to], tags: ["while it works", images, timeOf(timestamp)] }, view),
    ...(said ? [indented(view.words(said, STEER_ROWS))] : []),
  ];
}

interface Stored<T> {
  readonly content: unknown;
  readonly details?: Partial<T>;
}

export function steerMessageCard({ content, details = {} }: Stored<SteerDetails>, view: View): Part[] {
  const images = (Array.isArray(content) ? content : []).filter((block) => block?.type === "image").length;
  return steerCard({ imageCount: images, ...details, text: textOf(content) }, view);
}

export function backgroundCard({ content, details = {} }: Stored<BackgroundDetails>, view: View): Part[] {
  const stored = textOf(content);
  const said = stored.startsWith(BACKGROUND_TRANSCRIPT_PREFIX)
    ? stored.slice(BACKGROUND_TRANSCRIPT_PREFIX.length).trimStart()
    : stored;
  const { from = { name: AGY }, tools = [], usage, steps = 0 } = details;
  // The text ends with a line for each tool, for other models; here they share one.
  const words = linesOf(said)
    .slice(0, tools.length ? -tools.length : undefined)
    .join("\n")
    .trim();
  const calls = tools.map(({ name, status, title }) => ({ name, state: callState(status), about: title ?? "" }));
  return [
    ...head({ from, to: [YOU], tags: ["between turns"] }, view),
    ...(words ? [indented(view.words(words, REPLY_ROWS))] : []),
    ...callsOf({ calls }, view).map((part) => indented(part)),
    ...view.details(() =>
      usage
        ? [
            indented(
              view.dim(
                `${plural(steps, "step")} · ${usage.input} in · ${usage.output} out · ${usage.cacheRead} cached · $${usage.costUsd.toFixed(4)}`,
              ),
            ),
          ]
        : [],
    ),
  ];
}
