import { createHash } from "node:crypto";
import { constants, copyFileSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext, ToolCallEvent, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { sessionFolder } from "../artifacts/store.ts";
import { copiesNote, splitReferences, type Reference } from "../messages/chips.ts";
import { textOf } from "../messages/content.ts";

function original(path: string, cwd: string): string {
  const absolute = resolve(cwd, path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

/** Pi's edit tries these spellings, in order, only when the given one is missing. Write never does. */
function editTarget(path: string, cwd: string): string {
  const variants = (name: string) => {
    const decomposed = name.normalize("NFD");
    return [
      name,
      name.replace(/ (AM|PM)\./gi, "\u202f$1."),
      decomposed,
      name.replaceAll("'", "’"),
      decomposed.replaceAll("'", "’"),
    ];
  };
  const spaces = path.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
  for (const spelling of new Set([...variants(path), ...variants(spaces)])) {
    const target = original(spelling, cwd);
    if (lstatSync(target, { throwIfNoEntry: false })) return target;
  }
  return original(path, cwd);
}

function hardLink(path: string): string | undefined {
  try {
    const info = statSync(path, { bigint: true });
    return info.nlink > 1n ? `${info.dev}:${info.ino}` : undefined;
  } catch {
    return undefined;
  }
}

/** Protects the originals named in user messages on this branch. Pi reports edit and write, not shell or converter I/O. */
export class WorkingCopies {
  readonly #ctx: ExtensionContext;
  readonly #agentDir: string;
  readonly #project: string;

  constructor(ctx: ExtensionContext, agentDir: string) {
    this.#ctx = ctx;
    this.#agentDir = agentDir;
    this.#project = original(ctx.cwd, ctx.cwd);
  }

  note(references: readonly Reference[]): string | undefined {
    return references.some((item) => this.#protected(item)) ? copiesNote(this.#folder) : undefined;
  }

  guard({ input, toolName }: ToolCallEvent): ToolCallEventResult | undefined {
    if (toolName !== "edit" && toolName !== "write") return undefined;
    const named = (input as { path?: unknown })?.path;
    if (typeof named !== "string") return undefined;
    let target: string;
    try {
      const path = named.startsWith("file://") ? fileURLToPath(named) : named;
      target = toolName === "edit" ? editTarget(path, this.#ctx.cwd) : original(path, this.#ctx.cwd);
    } catch {
      return undefined;
    }
    const path = this.#attached(target);
    if (!path) return undefined;
    try {
      const copy = this.#copy(path);
      return {
        block: true,
        reason: `${path} is an attached original and stays as it is. Use edit or write on its working copy at ${copy} instead. Only if the user asked for the original itself to change, replace it with the finished copy.`,
      };
    } catch {
      return {
        block: true,
        reason: `Could not make a working copy of ${path} in ${this.#folder}. The original was not changed.`,
      };
    }
  }

  get #folder(): string {
    return join(sessionFolder(this.#agentDir, this.#ctx.sessionManager.getSessionId()), "copies");
  }

  #attached(target: string): string | undefined {
    const link = hardLink(target);
    for (const entry of this.#ctx.sessionManager.getBranch()) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const { references } = splitReferences(textOf(entry.message.content));
      for (const item of references) {
        const path = this.#protected(item);
        if (path && (path === target || (link && hardLink(path) === link))) return path;
      }
    }
    return undefined;
  }

  #protected({ kind, path }: Reference): string | undefined {
    if (kind === "folder") return undefined;
    const target = original(path, this.#ctx.cwd);
    if (kind !== "file") return target;
    const inside = relative(this.#project, target);
    return inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? target : undefined;
  }

  #copy(path: string): string {
    // A folder per original: names may repeat, and a reopened session finds the same copy without an index.
    const id = createHash("sha256").update(path).digest("hex").slice(0, 12);
    const directory = join(this.#folder, id);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const copy = join(directory, basename(path));
    try {
      copyFileSync(path, copy, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(copy).isFile()) throw error;
    }
    return copy;
  }
}
