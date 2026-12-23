import { accessSync, constants, existsSync } from "node:fs";
import { basename, delimiter, join } from "node:path";

export function findProgram(name: string, path = process.env.PATH ?? ""): string | undefined {
  const candidates = path.split(delimiter).filter(Boolean);
  return candidates
    .map((folder) => join(folder, name))
    .find((candidate) => {
      try {
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

/**
 * The Node that runs this Pi, or the one on PATH once that is gone: Homebrew deletes the old version under a running Pi
 * when it upgrades Node.
 */
export function nodeProgram(running = process.execPath, path?: string): string {
  return existsSync(running) ? running : (findProgram(basename(running), path) ?? running);
}
