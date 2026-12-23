import {
  BACKGROUND_TRANSCRIPT_PREFIX,
  steerPrefixOf,
  type BackgroundDetails,
  type SteerDetails,
  type SteerEntry,
} from "../entries.ts";
import { textOf } from "../history/messages.ts";
import { plural } from "../kit/text.ts";
import { firstLine, joined, linesOf, type View } from "./view.ts";

const MAX_PREVIEW = 140;
const SHORT_REPLY_LINES = 12;

const NO_STEER = "↪ Steered AGY turn";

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

export function steerLines(steer: Partial<SteerEntry> | undefined, view: View): string[] {
  if (!steer) return [view.dim(NO_STEER)];
  const { text = "", via = "live", imageCount = 0 } = steer;
  const said = steerText(text);
  const images = imageCount ? `[+${plural(imageCount, "image")}]` : "";
  const about = joined(firstLine(said, MAX_PREVIEW) ?? "(attachment)", images);
  const isLonger = said.includes("\n") || said.length > MAX_PREVIEW;
  return [
    `↪ ${view.paint("accent", "Steered AGY")} ${view.dim(`(${via})`)} ${view.muted(about)}`,
    ...view.details(() =>
      isLonger
        ? view.block(
            linesOf(said).map((line) => `  ${line}`),
            "toolOutput",
          )
        : [],
    ),
  ];
}

interface Stored<T> {
  readonly content: unknown;
  readonly details?: Partial<T>;
}

export function steerMessageLines({ content, details = {} }: Stored<SteerDetails>, view: View): string[] {
  const images = (Array.isArray(content) ? content : []).filter((block) => block?.type === "image").length;
  return steerLines(
    { text: textOf(content), via: details.via || "live", imageCount: details.imageCount ?? images },
    view,
  );
}

export function backgroundLines({ content, details }: Stored<BackgroundDetails>, view: View): string[] {
  const stored = textOf(content);
  const said = stored.startsWith(BACKGROUND_TRANSCRIPT_PREFIX)
    ? stored.slice(BACKGROUND_TRANSCRIPT_PREFIX.length).trimStart()
    : stored;
  const usage = details?.usage;
  return [
    view.title("◆ AGY replied between turns"),
    ...view.block(said, undefined, view.expanded ? undefined : SHORT_REPLY_LINES),
    ...view.details(() =>
      usage
        ? [
            view.dim(
              `${details.steps ?? 0} steps · ${usage.input} in · ${usage.output} out · ${usage.cacheRead} cached · $${usage.costUsd.toFixed(4)}`,
            ),
          ]
        : [],
    ),
  ];
}
