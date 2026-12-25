import { realpathSync, statSync, type Stats } from "node:fs";
import { extname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { namedType } from "./types.ts";

type Exec = ExtensionAPI["exec"];

const OPEN_MS = 5000;
/** Source files that Windows runs by their type; elsewhere the executable bit decides. */
const WINDOWS_SCRIPTS = new Set("js jsx py rb pl php lua sh bash ps1 bat cmd".split(" ").map((type) => `.${type}`));

/** A local absolute path (no share, no URL) as the file system resolves it: a symlink is judged by what it points to. */
function localTarget(path: string): { real: string; info: Stats } | undefined {
  if (!isAbsolute(path) || /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(path)) return undefined;
  try {
    const real = realpathSync(path);
    return { real, info: statSync(real) };
  } catch {
    return undefined;
  }
}

/**
 * Whether the system shows this file rather than runs it. What may be opened is listed, not what may not: the system
 * also runs, installs, mounts or connects to files without an executable bit (.terminal, .pkg, .jar, .mobileconfig,
 * .inetloc), and new kinds of them appear.
 */
export function openableFile(path: string): boolean {
  const target = localTarget(path);
  const type = target?.info.isFile() ? namedType(target.real) : undefined;
  if (!target || !type?.system) return false;
  if (type.system === "document") return true;
  return process.platform === "win32"
    ? !WINDOWS_SCRIPTS.has(extname(target.real).toLowerCase())
    : (target.info.mode & 0o111) === 0;
}

/** A local folder, shown in the file manager (on macOS revealed, so an app bundle is never launched). */
export function revealableFolder(path: string): string | undefined {
  const target = localTarget(path);
  return target?.info.isDirectory() ? target.real : undefined;
}

async function run(exec: Exec, program: string, args: string[]): Promise<boolean> {
  try {
    return (await exec(program, args, { timeout: OPEN_MS })).code === 0;
  } catch {
    return false;
  }
}

/** The system's opener. Not `cmd /c start`: cmd.exe reads & and ^ in a path as commands. */
function open(exec: Exec, target: string): Promise<boolean> {
  if (process.platform === "darwin") return run(exec, "open", [target]);
  if (process.platform === "win32") return run(exec, "rundll32", ["url.dll,FileProtocolHandler", target]);
  return run(exec, "xdg-open", [target]);
}

export async function openWithSystem(exec: Exec, path: string): Promise<boolean> {
  const folder = revealableFolder(path);
  if (folder) return process.platform === "darwin" ? run(exec, "open", ["-R", folder]) : open(exec, folder);
  return openableFile(path) && open(exec, path);
}

export async function openAddress(exec: Exec, address: string): Promise<boolean> {
  const url = URL.parse(address);
  return url !== null && ["https:", "http:", "mailto:"].includes(url.protocol) && open(exec, url.href);
}

/** A folder with a type (`Tool.app`, `Disk.sparsebundle`) can be a program or an installer; `v1.2.3` has none. */
const TYPED_FOLDER = /^\.[a-z]/i;

/**
 * The address a click may open for a local path this extension links on its own: a document or a folder, never a
 * program. Links the model wrote as links follow Pi's own rule, which is that the file exists.
 */
export function clickTarget(path: string): string | undefined {
  const target = localTarget(path);
  const shown = target?.info.isDirectory() ? !TYPED_FOLDER.test(extname(target.real)) : openableFile(path);
  return target && shown ? pathToFileURL(path).href : undefined;
}
