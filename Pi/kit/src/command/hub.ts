import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { Look } from "../layout/look.ts";
import { lazy } from "../lazy.ts";
import { slash, type PackageIdentity } from "../package.ts";
import { errorMessage, plainText, plainLine } from "../text.ts";

const columns = lazy(() => import("../layout/columns.ts"));
const PLAIN: Look = { fg: (_color, text) => text, bg: (_color, text) => text, bold: (text) => text };
/** Pi's margin on both sides of what a command says. */
const MARGIN = 2;

interface CommandInput {
  readonly words: readonly string[];
  readonly text: string;
}

export interface Candidate {
  readonly word: string;
  readonly about?: string;
}

export interface Subcommand {
  readonly name: string;
  readonly about: string;
  /** Its arguments as help shows them, such as `<key> <value>`. */
  readonly takes?: string;
  /** What can stand after these words; undefined when nothing can be offered. */
  complete?(words: readonly string[]): readonly Candidate[] | undefined | Promise<readonly Candidate[] | undefined>;
  run(input: CommandInput, ctx: ExtensionCommandContext): void | Promise<void>;
}

export type Level = "info" | "warning" | "error";
export type Say = (ctx: ExtensionCommandContext, message: string, level?: Level) => void;

export const notify: Say = (ctx, message, level = "info") => {
  if (ctx.hasUI) ctx.ui.notify(plainText(message), level);
};

export function output(say?: Say): Say {
  return say ? (ctx, message, level) => say(ctx, plainText(message), level) : notify;
}

/** Input a subcommand cannot use: shown as a hint, not as a failure. */
export class UsageError extends Error {}

interface HubOptions {
  readonly identity: PackageIdentity;
  readonly about: string;
  /** The subcommand a bare `/command` runs. */
  readonly bare: string;
  readonly formerly?: Readonly<Record<string, string>>;
  readonly say?: Say;
  /** Lines help adds below the subcommands. */
  notes?(): readonly string[];
}

export class CommandHub {
  readonly #options: HubOptions;
  readonly #subcommands: ReadonlyMap<string, Subcommand>;

  constructor(options: HubOptions, subcommands: readonly Subcommand[]) {
    this.#options = options;
    const help: Subcommand = {
      name: "help",
      about: "List every subcommand",
      run: async (_input, ctx) => {
        const room = ctx.mode === "tui" ? (process.stdout.columns ?? 80) - MARGIN : Infinity;
        this.#say(ctx, await this.help(room));
      },
    };
    const all = [...subcommands, help].map((item) => [item.name, item] as const);
    this.#subcommands = new Map(all);
    if (this.#subcommands.size !== all.length)
      throw new Error(`${slash(options.identity)} has two subcommands of one name.`);
  }

  get subcommands(): readonly Subcommand[] {
    return [...this.#subcommands.values()];
  }

  get usage(): string {
    return `Usage: ${slash(this.#options.identity)} [${[...this.#subcommands.keys()].join("|")}]`;
  }

  async help(width: number): Promise<string> {
    const { identity, notes } = this.#options;
    const { fields } = await columns();
    const all = this.subcommands.map(
      ({ name, takes, about }) => [[name, takes].filter(Boolean).join(" "), about] as const,
    );
    return [
      `${identity.product} ${identity.version} · ${slash(identity)} <subcommand>`,
      ...fields(all, width - 2, PLAIN).map((row) => `  ${row}`),
      ...(notes?.() ?? []),
    ].join("\n");
  }

  register(pi: Pick<ExtensionAPI, "registerCommand">): void {
    pi.registerCommand(this.#options.identity.command, {
      description: this.#options.about,
      getArgumentCompletions: (prefix) => this.complete(prefix),
      handler: (args, ctx) => this.run(args, ctx),
    });
  }

  /** A top-level command that stands for one subcommand. */
  registerAlias(pi: Pick<ExtensionAPI, "registerCommand">, alias: string, subcommand: string): void {
    const { about, complete } = this.#find(subcommand);
    pi.registerCommand(alias, {
      description: about,
      ...(complete
        ? {
            getArgumentCompletions: async (prefix: string) => {
              const items = await this.complete(`${subcommand} ${prefix}`);
              return items?.map((item) => ({ ...item, value: item.value.slice(subcommand.length + 1) })) ?? null;
            },
          }
        : {}),
      handler: (args, ctx) => this.run(`${subcommand} ${args}`, ctx),
    });
  }

  async run(input: string, ctx: ExtensionCommandContext): Promise<void> {
    let [, first = "", text = ""] = /^\s*(\S*)\s*([\s\S]*?)\s*$/.exec(input) ?? [];
    try {
      const previous = this.#options.formerly;
      const name = first.toLowerCase();
      if (previous && Object.hasOwn(previous, name)) {
        const [replacement = "", ...args] = previous[name]!.trim().split(/\s+/);
        first = replacement;
        text = [...args, text].join(" ").trim();
      }
      const subcommand = this.#find(first ? first.toLowerCase() : this.#options.bare);
      await subcommand.run({ text, words: text ? text.split(/\s+/) : [] }, ctx);
    } catch (error) {
      this.#say(ctx, errorMessage(error), error instanceof UsageError ? "warning" : "error");
    }
  }

  async complete(prefix: string): Promise<AutocompleteItem[] | null> {
    const words = prefix.trimStart().split(/\s+/);
    const typed = words.at(-1) ?? "";
    const before = words.slice(0, -1);
    const [name, ...rest] = before;
    let candidates: readonly Candidate[] | undefined;
    try {
      candidates =
        name === undefined
          ? this.subcommands.map((item) => ({ word: item.name, about: item.about }))
          : await this.#subcommands.get(name)?.complete?.(rest);
    } catch {
      // An uncaught completion failure terminates Pi's editor.
      return null;
    }
    // A finished word offers nothing, so Enter runs the command instead of accepting a completion.
    const matches = (candidates ?? []).filter(({ word }) => word.startsWith(typed) && word !== typed);
    if (!matches.length) return null;
    return matches.map(({ word, about }) => ({
      value: [...before, word].join(" "),
      label: plainLine(word),
      ...(about ? { description: plainLine(about) } : {}),
    }));
  }

  #find(name: string): Subcommand {
    const subcommand = this.#subcommands.get(name);
    if (!subcommand) throw new UsageError(`Unknown subcommand "${name}". ${this.usage}`);
    return subcommand;
  }

  #say(ctx: ExtensionCommandContext, message: string, level?: Level): void {
    try {
      output(this.#options.say)(ctx, message, level);
    } catch {
      // Pi replaced the session the command ran in.
    }
  }
}
