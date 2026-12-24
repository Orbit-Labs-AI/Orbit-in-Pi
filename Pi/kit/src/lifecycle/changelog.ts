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
export function changelogBetween(text: string, from: string, to: string, packageName: string): string {
  const compare = releaseOrder(text);
  return changelogSections(text)
    .filter(({ version }) => compare(version, from) > 0 && compare(version, to) <= 0)
    .map(({ markdown }) => markdown.replace(/^##\s+/, `## ${packageName} `))
    .join("\n\n");
}

export function condensedNotes(markdown: string, maxLines = 24): string {
  const lines = markdown
    .split("\n")
    .filter((line) => /^(?:##+ |- )/.test(line))
    .map((line) => line.replace(/^##\s+\S+\s+|^###\s+/, "").replaceAll("**", ""))
    .map((line) => (line.length > 160 ? `${line.slice(0, 157)}…` : line));
  if (lines.length <= maxLines) return lines.join("\n");
  return [...lines.slice(0, maxLines), `… ${lines.length - maxLines} more in CHANGELOG.md`].join("\n");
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
