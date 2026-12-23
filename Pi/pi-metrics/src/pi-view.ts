import type { ContextUsage, ExtensionAPI, ExtensionContext, SessionManager } from "@earendil-works/pi-coding-agent";
import type { Appearance } from "./protocol/snapshot.ts";
import { cleanContext } from "./usage/totals.ts";

/** What Pi hands extensions as its session manager. It is the whole one, though the type leaves the count out. */
export type Sessions = ExtensionContext["sessionManager"] & Pick<SessionManager, "getEntryCount">;

export type PiModel = NonNullable<ExtensionContext["model"]>;
type PiSettings = ReturnType<ExtensionAPI["getSettings"]>;
type ToolInfo = ReturnType<ExtensionAPI["getAllTools"]>[number];
type CommandInfo = ReturnType<ExtensionAPI["getCommands"]>[number];

export const sessionsOf = (ctx: ExtensionContext): Sessions => ctx.sessionManager as Sessions;

/**
 * Pi as the metrics read it, through the context of its latest event. Pi's API and contexts throw once it replaced the
 * session, which a dashboard can still ask about for a moment.
 */
export class PiView {
  readonly #pi: ExtensionAPI;
  #ctx: ExtensionContext | undefined;

  constructor(pi: ExtensionAPI) {
    this.#pi = pi;
  }

  attach(ctx: ExtensionContext): void {
    this.#ctx = ctx;
  }

  get context(): ExtensionContext | undefined {
    return this.#ctx;
  }

  get sessions(): Sessions | undefined {
    return this.#read((ctx) => sessionsOf(ctx));
  }

  get model(): PiModel | undefined {
    return this.#read((ctx) => ctx.model);
  }

  get thinkingLevel(): string | undefined {
    return this.#read((ctx) => ctx.thinkingLevel ?? this.#pi.getThinkingLevel());
  }

  /** Whether Pi's theme is made for a dark or for a light terminal. */
  get appearance(): Appearance {
    return this.#read((ctx) => ctx.ui.theme.appearance) ?? "dark";
  }

  /** How full the context is. Pi walks the whole session to tell. */
  get contextUsage(): ContextUsage | null {
    return cleanContext(this.#read((ctx) => ctx.getContextUsage()));
  }

  get systemPrompt(): string | undefined {
    return this.#read((ctx) => ctx.getSystemPrompt());
  }

  get settings(): PiSettings | undefined {
    return this.#read(() => this.#pi.getSettings());
  }

  get tools(): readonly ToolInfo[] {
    return this.#read(() => this.#pi.getAllTools()) ?? [];
  }

  /** The names of the tools the model is told of. */
  get activeTools(): ReadonlySet<string> | undefined {
    const names = this.#read(() => this.#pi.getActiveTools());
    return names && new Set(names);
  }

  get commands(): readonly CommandInfo[] {
    return this.#read(() => this.#pi.getCommands()) ?? [];
  }

  /** The tokens Pi keeps free, below which it compacts the context by itself. */
  get reserveTokens(): number | null {
    const { model } = this;
    const compaction = this.settings?.compaction;
    const own = model && compaction?.modelOverrides?.[`${model.provider}/${model.id}`]?.reserveTokens;
    const reserve = own ?? compaction?.reserveTokens;
    return Number.isSafeInteger(reserve) && Number(reserve) >= 0 ? Number(reserve) : null;
  }

  #read<T>(read: (ctx: ExtensionContext) => T): T | undefined {
    try {
      return this.#ctx && read(this.#ctx);
    } catch {
      return undefined;
    }
  }
}
