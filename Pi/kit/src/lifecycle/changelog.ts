import { gunzipSync } from "node:zlib";
import { compareVersions } from "./versions.ts";

interface ChangelogSection {
  readonly version: string;
  readonly markdown: string;
}

const HEADING = /^##\s+\[?(\d+\.\d+\.\d+)\]?/;
/** A release from before the numbers started again lower. Under a `## ` heading, Pi would show it at every start. */
const BEFORE_RESET = /^###\s+\[?(\d+\.\d+\.\d+)\]?/gm;

/** Compares two releases by age: those from before a version reset are older, although their numbers are higher. */
export function releaseOrder(text: string): typeof compareVersions {
  const old = new Set([...text.matchAll(BEFORE_RESET)].map(([, version]) => version));
  return (a, b) => Number(old.has(b)) - Number(old.has(a)) || compareVersions(a, b);
}

/** The sections as Pi reads them: from a `## x.y.z` heading to the next `## ` heading. */
export function changelogSections(text: string): ChangelogSection[] {
  return text.split(/^(?=## )/m).flatMap((part) => {
    const version = HEADING.exec(part)?.[1];
    return version ? [{ version, markdown: part.trim() }] : [];
  });
}

/** The notes of the releases after `from` up to `to`, with the package name in each heading as Pi shows them. */
export function changelogBetween(
  text: string,
  from: string,
  to: string,
  packageName: string,
  select?: (version: string, markdown: string) => string | undefined,
): string {
  const compare = releaseOrder(text);
  return changelogSections(text)
    .filter(({ version }) => compare(version, from) > 0 && compare(version, to) <= 0)
    .flatMap(({ version, markdown }) => {
      const notes = select ? select(version, markdown) : markdown;
      return notes ? [notes.replace(/^##\s+/, `## ${packageName} `)] : [];
    })
    .join("\n\n");
}

export interface ReleaseNotes {
  readonly summary: string;
  readonly full?: string;
}

/** The bundle nests each plugin's topics under its name. Keep the first note per plugin (per topic on its own). */
export function condensedNotes(markdown: string): ReleaseNotes {
  const full = markdown
    .replace(/^## +\S+ +|^#{3,} +/gm, "")
    .replaceAll("**", "")
    .trim();
  const lines = full.split("\n").filter(Boolean);
  if (lines.length <= 24 && lines.every((line) => line.length <= 160)) return { summary: lines.join("\n") };

  const highlights = new Map<string, string>();
  let section = "";
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) section = "";
    if (line.startsWith("### ")) section = line.slice(4).replace(/ +\d+\.\d+\.\d+$/, "");
    if (!line.startsWith("- ") || highlights.has(section)) continue;
    const note = line
      .slice(2)
      .replaceAll("**", "")
      .replace(/([.!?]) .*/, "$1");
    const short = note.length > 160 ? `${note.slice(0, 157)}…` : note;
    highlights.set(section, section ? `- ${section}: ${short}` : `- ${short}`);
  }
  return highlights.size ? { summary: [...highlights.values()].join("\n"), full } : { summary: full };
}

const BLOCK = 512;

/** The CHANGELOG.md in an npm tarball: gzip of a tar whose entries lie under `package/`. */
export function changelogFromTarball(tarball: Uint8Array): string | undefined {
  let tar: Buffer;
  try {
    tar = gunzipSync(tarball);
  } catch {
    return undefined;
  }
  const field = (from: number, to: number): string =>
    tar.subarray(from, to).toString("utf8").replace(/\0.*$/s, "").trim();
  for (let offset = 0; offset + BLOCK <= tar.length;) {
    const name = field(offset, offset + 100);
    const size = Number.parseInt(field(offset + 124, offset + 136) || "0", 8);
    if (!name || !Number.isSafeInteger(size) || size < 0) return undefined;
    const body = offset + BLOCK;
    if (name === "package/CHANGELOG.md") return tar.subarray(body, body + size).toString("utf8");
    offset = body + Math.ceil(size / BLOCK) * BLOCK;
  }
  return undefined;
}
