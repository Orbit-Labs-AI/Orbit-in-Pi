import { basename } from "node:path";
import { formatBytes, plainLine, plural } from "../kit/text.ts";

export const ARTIFACT_TOOL = "artifact";

export interface ArtifactPage {
  readonly file: string;
  readonly title: string;
  readonly generated: boolean;
}

export interface ArtifactDetails {
  readonly generated?: boolean;
  readonly title: string;
  readonly path: string;
  readonly bytes: number;
  readonly problems: readonly string[];
}

export interface ArtifactReport {
  /** Beside the chat, over the whole screen, waiting to be opened, or not possible here and why. */
  readonly place: "side" | "full" | "window" | "waiting" | { readonly unavailable: string };
  readonly problems: readonly string[];
  readonly size?: {
    readonly width: number;
    readonly height: number;
    readonly contentWidth: number;
    readonly contentHeight: number;
  };
  readonly picture?: string;
  /** The beginning of the page's text, for a model that cannot see the picture. */
  readonly text?: string;
  /** The page was open and its file had not changed, so it is as the user left it. */
  readonly kept: boolean;
}

function whereIs(place: ArtifactReport["place"], opening: string): string {
  if (typeof place === "object")
    return `The page cannot be shown in Pi: ${place.unavailable} The user can open the file outside Pi.`;
  if (place === "window") return "The user sees the page in a private browser window.";
  if (place === "waiting") return `The page is ready. The user opens it with ${opening}.`;
  return `The user sees the page ${place === "side" ? "beside the chat" : "on the whole screen"}.`;
}

function howLarge({ size, kept }: ArtifactReport): string[] {
  if (!size) return [];
  const beyond = [
    ...(size.contentHeight > size.height + 1 ? [`it is ${size.contentHeight} px tall`] : []),
    ...(size.contentWidth > size.width + 1 ? [`it is ${size.contentWidth} px wide, so it scrolls sideways`] : []),
  ];
  const as = kept ? "This is the page as the user has it now" : "Rendered";
  return [`${as} at ${size.width}×${size.height} CSS px${beyond.length ? `; ${beyond.join(" and ")}` : ""}.`];
}

/** What the model reads: where the page is, how to change it, and what is wrong with it. */
export function reportText({ path, bytes }: ArtifactDetails, report: ArtifactReport, opening: string): string {
  const { place, problems, size, text } = report;
  return [
    `${whereIs(place, opening)} File: ${plainLine(path)} (${formatBytes(bytes)}).`,
    ...howLarge(report),
    ...(problems.length
      ? ["Problems in the page:", ...problems.map((problem) => `- ${problem}`)]
      : size
        ? ["No errors."]
        : []),
    ...(text ? ["", "Text on the page:", text] : []),
  ].join("\n");
}

/** What the transcript says about a result: the file, and what is wrong with it. */
export function resultLines({ path, bytes, problems }: ArtifactDetails) {
  const [first] = problems;
  return {
    name: plainLine(basename(path)),
    size: formatBytes(bytes),
    problem: first === undefined ? undefined : `${plural(problems.length, "problem")} in the page: ${plainLine(first)}`,
  };
}
