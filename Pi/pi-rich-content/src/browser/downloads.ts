import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import type { Chrome, Params } from "./chrome.ts";

const MAX_COPIES = 1000;
const MAX_NAME = 80;

export function downloadFolder(): string {
  const downloads = join(homedir(), "Downloads");
  return existsSync(downloads) ? downloads : tmpdir();
}

/** Marks a file as downloaded, as browsers do: macOS then warns before it opens an app or a script. */
async function markDownloaded(path: string): Promise<void> {
  if (process.platform !== "darwin") return;
  const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Pi;`;
  // Not every disk can keep the mark.
  await promisify(execFile)("/usr/bin/xattr", ["-w", "com.apple.quarantine", mark, path], { timeout: 2000 }).catch(
    () => undefined,
  );
}

/**
 * Moves a file a page saved into a folder of the user, under the page's name for it or the next free one. Nothing there
 * is replaced, and the name can neither leave the folder nor hide the file.
 */
export async function keepFile(from: string, folder: string, suggested: string): Promise<string> {
  const plain = suggested.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069/\\:]+/g, "_");
  const name = plain.replace(/^[.\s_]+/, "") || "download";
  const extension = extname(name).slice(0, 20);
  const stem = Array.from(name.slice(0, name.length - extname(name).length))
    .slice(0, MAX_NAME)
    .join("");
  for (let copy = 0; copy < MAX_COPIES; copy++) {
    const path = join(folder, `${stem}${copy ? ` (${copy})` : ""}${extension}`);
    try {
      await copyFile(from, path, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    await markDownloaded(path);
    await rm(from, { force: true });
    return path;
  }
  throw new Error(`${name} exists too many times in ${folder}.`);
}

interface Download {
  readonly file: string;
  readonly name: string;
  readonly granted: Promise<boolean>;
}

interface DownloadsOptions {
  readonly folder: string;
  /** The page on screen, which is the one that can save, and whether the user let it. */
  asker(frameId: string): { readonly file: string; grants(act: "save"): Promise<boolean> } | undefined;
  saved(file: string, path: string | undefined): void;
}

/** The files pages save. Chrome keeps them to itself until the user gets them: on its own it replaces files of a name. */
export class Downloads {
  readonly #options: DownloadsOptions;
  readonly #running = new Map<string, Download>();

  constructor(options: DownloadsOptions) {
    this.#options = options;
  }

  async follow(chrome: Chrome): Promise<void> {
    this.#running.clear();
    chrome.listen("", (method, params) => {
      if (method === "Browser.downloadWillBegin") this.#begin(chrome, params);
      else if (method === "Browser.downloadProgress") this.#progress(chrome, params);
    });
    const behavior = { behavior: "allowAndName", downloadPath: chrome.downloads, eventsEnabled: true };
    await chrome.call("Browser.setDownloadBehavior", behavior);
  }

  #begin(chrome: Chrome, { guid, frameId, suggestedFilename }: Params): void {
    const id = String(guid ?? "");
    const page = typeof frameId === "string" ? this.#options.asker(frameId) : undefined;
    const granted = page ? page.grants("save").catch(() => false) : Promise.resolve(false);
    if (page) this.#running.set(id, { file: page.file, name: String(suggestedFilename ?? ""), granted });
    void granted
      .then((yes) => (yes ? undefined : chrome.call("Browser.cancelDownload", { guid: id })))
      .catch(() => undefined);
  }

  #progress(chrome: Chrome, { guid, state }: Params): void {
    if (state === "inProgress") return;
    const id = String(guid ?? "");
    const download = this.#running.get(id);
    this.#running.delete(id);
    if (!download || state !== "completed") return;
    void download.granted.then(async (yes) => {
      if (!yes) return;
      const kept = await keepFile(join(chrome.downloads, id), this.#options.folder, download.name).catch(
        () => undefined,
      );
      this.#options.saved(download.file, kept);
    });
  }
}
