import { execFile } from "node:child_process";
import { lstat, readFile, readdir, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ownedFolder } from "../files/temporary.ts";
import type { DocumentType } from "../files/types.ts";
import { nodeProgram } from "../kit/programs.ts";
import { formatBytes, plural } from "../kit/text.ts";
import { MAX_COLORED } from "./color-limit.mjs";

async function folder(path: string) {
  const all = await readdir(path, { withFileTypes: true });
  const visible = all.filter(({ name }) => !name.startsWith("."));
  const hidden = all.length - visible.length;
  const names = new Intl.Collator(undefined, { numeric: true });
  visible.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || names.compare(a.name, b.name));
  const sizes: number[] = [];
  const rows = await Promise.all(
    visible.slice(0, 2000).map(async (item, index) => {
      const info = await lstat(join(path, item.name)).catch(() => undefined);
      const dir = item.isDirectory();
      sizes[index] = dir || !info ? -1 : info.size;
      return [
        item.name + (dir ? "/" : ""),
        dir ? "Folder" : extname(item.name).slice(1).toUpperCase() || "File",
        dir || !info ? "" : formatBytes(info.size),
        info?.mtime.toISOString().slice(0, 16).replace("T", " ") ?? "",
      ];
    }),
  );
  const count = visible.length ? plural(visible.length, "entry", "entries") : "Empty folder";
  const note =
    count + (rows.length < visible.length ? ", the first 2000 shown" : "") + (hidden ? `, ${hidden} hidden` : "");
  return [{ columns: ["Name", "Kind", "Size", "Changed (UTC)"], rows, note, numeric: { 2: sizes } }];
}

async function picture(file: string) {
  const dir = await ownedFolder("preview");
  try {
    const target = join(dir, "preview.png");
    const convert = promisify(execFile);
    const { stdout } = await convert("/usr/bin/sips", ["-g", "pixelHeight", "-g", "pixelWidth", file], {
      timeout: 2000,
      killSignal: "SIGKILL",
    });
    const [a, b] = [...stdout.matchAll(/pixel(?:Height|Width): (\d+)/g)].slice(-2).map(([, n]) => Number(n));
    if (!a || !b || a * b > 100_000_000) throw new Error("Unreadable picture or more than 100 megapixels.");
    const shrink = Math.max(a, b) > 3072 ? ["-Z", "3072"] : [];
    await convert("/usr/bin/sips", ["-s", "format", "png", ...shrink, file, "--out", target], {
      timeout: 5500,
      killSignal: "SIGKILL",
    });
    if ((await lstat(target)).size > 24 * 1024 ** 2) throw new Error("The converted picture exceeds 24 MB.");
    return (await readFile(target)).toString("base64");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A thread shares V8's fatal allocation failures with Pi. The parser gets its own process and no terminal. */
async function parsed(file: string, task: string) {
  const node = nodeProgram();
  const program = fileURLToPath(new URL("./parse-worker.mjs", import.meta.url));
  let result: unknown;
  try {
    const { stdout } = await promisify(execFile)(node, ["--max-old-space-size=96", program, task, file], {
      timeout: 6000,
      killSignal: "SIGKILL",
      maxBuffer: 12 * 1024 ** 2,
      windowsHide: true,
    });
    result = JSON.parse(stdout);
  } catch (error) {
    const cause = error as NodeJS.ErrnoException & { killed?: boolean };
    if (cause.code === "ENOENT")
      throw new Error("This preview requires Node.js on PATH. Click Open to use its default app.");
    if (cause.killed)
      throw new Error("Reading exceeded the six-second time or output limit. Click Open to use its default app.");
    throw new Error(
      "The isolated parser stopped. This file may be damaged or too large; click Open to view it outside Pi.",
    );
  }
  if (!result || typeof result !== "object" || !("value" in result))
    throw new Error(
      result && typeof result === "object" && "error" in result
        ? String(result.error)
        : "The parser returned no preview.",
    );
  return result.value;
}

export async function prepareFile(
  file: string,
  task: NonNullable<DocumentType["prepare"]>,
  size: number,
): Promise<unknown> {
  switch (task) {
    case "rtf":
      return (await import("./converted-page.ts")).convertedText(file);
    case "picture":
      return picture(file);
    case "folder":
      return folder(file);
    case "yaml":
    case "toml":
    case "sqlite":
    case "parquet":
      return parsed(file, task);
    case "code":
      return size && size <= MAX_COLORED ? parsed(file, task) : undefined;
  }
}
