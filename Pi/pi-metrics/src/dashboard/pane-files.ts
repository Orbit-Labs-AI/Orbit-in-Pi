import { accessSync, constants, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Imports that load a module; those of types are gone once Node has stripped the types. */
const IMPORT = /^(?:import|export)\s(?!type\s)(?:[^"';]*?\sfrom\s)?\s*"(\.{1,2}\/[^"]+)"/gm;

/** A program in memory, with every module it loads by the relative paths they name. */
export class ProgramFiles {
  readonly #entry: string;
  readonly #sources = new Map<string, string>();

  constructor(entry: string) {
    this.#entry = entry;
    const files = new Set([entry]);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      this.#sources.set(file, source);
      for (const [, path = ""] of source.matchAll(IMPORT)) files.add(resolve(dirname(file), path));
    }
  }

  get paths(): string[] {
    return [...this.#sources.keys()];
  }

  /** Writes it into a folder, and tells where it starts there. */
  writeTo(folder: string): string {
    const root = dirname(dirname(this.#entry));
    const copyOf = (file: string): string => join(folder, relative(root, file));
    for (const [file, source] of this.#sources) {
      mkdirSync(dirname(copyOf(file)), { recursive: true });
      writeFileSync(copyOf(file), source);
    }
    return copyOf(this.#entry);
  }
}

/**
 * The program of the pane, read as soon as this module is: a Pi that runs on while an update replaces the package shows
 * the dashboard of the release it runs. It runs from a copy also because Node strips no types below node_modules.
 */
export const PANE_PROGRAM = new ProgramFiles(fileURLToPath(new URL("./pane-program.ts", import.meta.url)));

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The Node that Pi runs on; when Pi is the binary built with Bun, the first one on PATH. */
export function nodeProgram(
  { execPath, bun, path } = {
    execPath: process.execPath,
    bun: "bun" in process.versions,
    path: process.env.PATH ?? "",
  },
): string | undefined {
  if (!bun) return execPath;
  const name = process.platform === "win32" ? "node.exe" : "node";
  const folders = path.split(delimiter).filter(Boolean);
  return folders.map((folder) => join(folder, name)).find(isProgram);
}
