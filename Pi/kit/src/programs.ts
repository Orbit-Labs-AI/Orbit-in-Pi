import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** A negative PID asks about the whole process group. Only ESRCH proves it has gone. */
export function probeProcess(pid: number): "alive" | "dead" | "unknown" {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM") return "alive";
    return code === "ESRCH" ? "dead" : "unknown";
  }
}

export function isRunning(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0 && probeProcess(pid) === "alive";
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function findProgram(name: string, path = process.env.PATH ?? ""): string | undefined {
  for (const folder of path.split(delimiter)) {
    if (!folder) continue;
    const candidate = resolve(folder, name);
    if (executable(candidate)) return candidate;
  }
  return undefined;
}

/** Standalone Pi is a Bun executable. A running Node can also have disappeared in a Homebrew upgrade. */
export function nodeProgram(
  { execPath, bun, path } = {
    execPath: process.execPath,
    bun: "bun" in process.versions,
    path: process.env.PATH ?? "",
  },
): string {
  if (!bun && executable(execPath)) return execPath;
  const node = findProgram(process.platform === "win32" ? "node.exe" : "node", path);
  if (!node) throw new Error("Node.js was not found on PATH.");
  return node;
}
