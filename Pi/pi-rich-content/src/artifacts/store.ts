import { existsSync, readdirSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { completeDocument } from "../documents/html.ts";
import { displayName } from "../files/names.ts";
import { fileType } from "../files/types.ts";
import { IDENTITY } from "../identity.ts";
import { dataDirectory } from "../kit/package.ts";

const MAX_NAME = 60;

/** One folder for each session: the pages the model made, and its working copies of files the user attached. */
export const sessionFolders = (agentDir: string): string => join(dataDirectory(agentDir, IDENTITY), "artifacts");
export const stateFolder = (agentDir: string): string => join(dataDirectory(agentDir, IDENTITY), "artifact-state");

export const sessionFolder = (agentDir: string, session: string): string =>
  join(sessionFolders(agentDir), session.replace(/[^\w-]/g, "_"));

export function countFiles(folder: string): number {
  if (!existsSync(folder)) return 0;
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;
}

/** A file name anyone recognizes: the title's letters and digits of any script. */
export function artifactName(title: string): string {
  const words = title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const name = Array.from(words).slice(0, MAX_NAME).join("").replace(/-+$/, "");
  return `${name || "artifact"}.html`;
}

/** The file of a session's artifact. The same title is the same artifact. */
export async function artifactFile(agentDir: string, session: string, title: string): Promise<string> {
  const folder = sessionFolder(agentDir, session);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return join(await realpath(folder), artifactName(title));
}

/** A title for a page that says none, which no other page of the session has: it must not replace one. */
export async function freeTitle(agentDir: string, session: string): Promise<string> {
  for (let count = 1; ; count++) {
    const title = count === 1 ? "Artifact" : `Artifact ${count}`;
    if (!existsSync(await artifactFile(agentDir, session, title))) return title;
  }
}

export async function saveArtifact(file: string, page: { title: string; html: string }): Promise<void> {
  await writeFile(file, completeDocument(page.html, page.title), { mode: 0o600 });
}

/** The file a path names, checked to be something the viewer can show. It is shown where it is, never copied. */
export async function shownFile(path: string, cwd: string): Promise<string> {
  if (/^[\\/]{2}/.test(path) || /[\x00-\x1f]/.test(path)) throw new Error("Pass the path of a local file.");
  const absolute = resolve(cwd, path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
  const file = await realpath(absolute).catch(() => undefined);
  if (!file) throw new Error(`There is no file at ${absolute}.`);
  if (!fileType(file)?.reader)
    throw new Error(`The viewer cannot show ${displayName(file)}: it has no reader for this kind of file.`);
  return file;
}
