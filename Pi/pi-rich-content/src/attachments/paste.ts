import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { shellWords } from "../files/shell-words.ts";
import { fileType } from "../files/types.ts";
import { hasChip } from "../messages/chips.ts";

interface PastedPath {
  readonly raw: string;
  readonly path: string;
}

const MAX_CHARACTERS = 16_384;
/** For the whole paste: a list of paths longer than this is text about files, not files. */
const MAX_PATHS = 16;
const MAX_PATH = 4096;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
const LINE_BREAK_OR_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const PATH_START = /^(?:\/|~\/|\.\.?\/|file:\/\/\/)/i;

function insideProject(value: string, cwd: string): string | undefined {
  try {
    const project = realpathSync(cwd);
    const target = realpathSync(resolve(project, value));
    const child = relative(project, target);
    return child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child) ? undefined : target;
  } catch {
    return undefined;
  }
}

function locate(value: string, cwd: string): string | undefined {
  if (!value || value.length > MAX_PATH || CONTROL.test(value)) return undefined;
  if (/^file:\/\/\//i.test(value)) {
    const url = URL.parse(value);
    try {
      return url && !url.hostname && !url.search && !url.hash ? fileURLToPath(url) : undefined;
    } catch {
      return undefined;
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return undefined;
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  if (isAbsolute(value)) return value;
  return /^\.\.?\//.test(value) ? insideProject(value, cwd) : undefined;
}

/**
 * The file or folder a text names: absolute, `~/`, `./`, `../` or `file:///`. The result never holds a line break or
 * control character, however it came about (decoding, a home folder with one): it goes into a line the model reads.
 */
function resolvePath(text: string, cwd: string): string | undefined {
  const path = locate(text.trim(), cwd);
  return path !== undefined && !LINE_BREAK_OR_CONTROL.test(path) ? path : undefined;
}

function pathsOfLine(line: string, cwd: string): PastedPath[] | undefined {
  // Finder copies paths without quotes, also those with spaces.
  if (PATH_START.test(line) && /\s/.test(line) && !/["'\\]/.test(line)) {
    const path = resolvePath(line, cwd);
    if (path && fileType(path)) return [{ raw: line, path }];
  }
  const found = shellWords(line)?.map((raw) => ({ raw, path: resolvePath(raw, cwd) }));
  return found?.every((item): item is PastedPath => item.path !== undefined) ? found : undefined;
}

/** The files and folders of a paste that is nothing but their paths (drag and drop, Finder, Ctrl+V), one or more a line. */
export function pastedPaths(pasted: string, cwd: string): PastedPath[] | undefined {
  if (!pasted || pasted.length > MAX_CHARACTERS || CONTROL.test(pasted)) return undefined;
  const text = pasted.trim();
  if (!text || text.startsWith("`") || text.includes("[paste #") || hasChip(text)) return undefined;
  const lines = text.split(/\r?\n/).flatMap((line) => line.trim() || []);
  if (lines.length > MAX_PATHS) return undefined;
  const found = lines.map((line) => pathsOfLine(line, cwd));
  if (!found.every((paths) => paths !== undefined)) return undefined;
  const paths = found.flat();
  return paths.length <= MAX_PATHS && paths.every(({ path }) => fileType(path)) ? paths : undefined;
}

/** Shell (`!`) and slash-command drafts keep their literal paths. */
export const takesChips = (draft: string): boolean => !/^\s*!/.test(draft) && !/^\s*\/[\w-]+(?:\s|$)/.test(draft);
