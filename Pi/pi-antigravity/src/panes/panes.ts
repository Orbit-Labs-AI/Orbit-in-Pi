import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import type { AgyCli } from "../agy/cli.ts";
import { agyAppDataDir } from "../agy/files.ts";
import { RexClient, type Exec } from "../kit/rex/client.ts";
import { SideStrip } from "../kit/rex/strip.ts";
import { errorMessage } from "../kit/text.ts";
import { exec, shellQuote } from "../system/processes.ts";
import { isForTerminal, pagerCommand } from "./files.ts";
import { openOutside } from "./outside.ts";
import { rexScreen } from "./rex-screen.ts";
import { Pages, type PageKey } from "./sidecars.ts";
import { TmuxView } from "./tmux.ts";
import { showView, VIEWS, type AgyView, type PaneKey, type ScreenTiming } from "./views.ts";

/** Where a command was given: a pane opens only beside a terminal interface of Pi. */
type PaneContext = Pick<ExtensionContext, "cwd" | "mode">;

/** A conversation, and the account whose agy has to open it. */
export interface PaneConversation {
  readonly id: string;
  readonly accountId?: string | undefined;
}

interface PaneStatus {
  /** The pane Pi runs in; undefined outside of Rex. */
  readonly block?: string;
  readonly open: Readonly<Partial<Record<PaneKey, string>>>;
  readonly pages: readonly string[];
}

interface PaneOptions {
  readonly cli: Pick<AgyCli, "absoluteBinary">;
  readonly accounts: Pick<Accounts, "active">;
  readonly exec?: Exec;
  readonly timing?: ScreenTiming;
}

interface PaneRequest {
  readonly key: PaneKey;
  readonly label: string;
  /** The conversation or the file: asked for the same again, the pane comes up; for another, it is replaced. */
  readonly shows: string;
  readonly cwd: string;
  readonly focus: boolean;
  run(open: (command: readonly string[]) => Promise<string>): Promise<string>;
}

const PAGE_NAMES: Readonly<Record<PageKey, string>> = { "swarm-web": "Swarm web UI", metrics: "AGY metrics UI" };

/** AGY's views, files and web pages beside Pi. Each method says in words what came of it when no pane shows it. */
export class AgyPanes {
  readonly #options: PaneOptions;
  readonly #exec: Exec;
  readonly #open = new Map<PaneKey, { readonly block: string; readonly shows: string }>();
  readonly #pages = new Pages();
  /** What is opening. A close calls it off, for it would come up after that. */
  readonly #openings = new Set<{ readonly key: PaneKey | PageKey; readonly off: AbortController }>();

  constructor(options: PaneOptions) {
    this.#options = options;
    this.#exec = options.exec ?? exec;
  }

  get status(): PaneStatus {
    const block = RexClient.fromEnvironment(this.#exec)?.block;
    return {
      ...(block ? { block } : {}),
      open: Object.fromEntries([...this.#open].map(([key, pane]) => [key, pane.block])),
      pages: this.#pages.running,
    };
  }

  /** Whether a pane was opened for a conversation and not closed by Pi. */
  shows(key: PaneKey, conversationId: string): boolean {
    return this.#open.get(key)?.shows === conversationId;
  }

  /** One of AGY's views of a conversation. False outside of Rex. */
  view(view: AgyView, conversation: PaneConversation, ctx: PaneContext, focus = true): Promise<boolean> {
    const { key, label } = view;
    const { cwd } = ctx;
    return this.#opening(key, async (signal) => {
      const rex = await this.#rex(ctx);
      if (!rex) return false;
      const run: PaneRequest["run"] = (open) => this.#runView(rex, view, conversation, cwd, open);
      await this.#show(rex, { key, label, shows: conversation.id, cwd, focus, run }, signal);
      return true;
    });
  }

  /** What changed in the folder: in AGY's own view of a conversation, else as git shows it. */
  async diff(conversation: PaneConversation | undefined, ctx: PaneContext): Promise<string | undefined> {
    if (conversation && (await this.view(VIEWS.diff, conversation, ctx))) return undefined;
    const { key, label } = VIEWS.diff;
    const { cwd } = ctx;
    return this.#opening(key, async (signal) => {
      const rex = await this.#rex(ctx);
      if (!rex) return this.#diffSummary(cwd);
      const command = ["/bin/sh", "-c", `git -C ${shellQuote(cwd)} diff --color=always | less -R`];
      await this.#show(rex, { key, label, shows: "", cwd, focus: true, run: (open) => open(command) }, signal);
      return undefined;
    });
  }

  /** A file AGY wrote: text in a pane, anything else in the program the system has for it. */
  async file(path: string, ctx: PaneContext): Promise<string | undefined> {
    const file = resolve(ctx.cwd, path);
    if (!existsSync(file)) throw new Error(`Artifact not found: ${file}`);
    const [key, name] = ["agy-artifact", basename(file)] as const;
    return this.#opening(key, async (signal) => {
      const rex = await this.#rex(ctx);
      if (!isForTerminal(file))
        return (await openOutside(this.#exec, file, rex)) ? `Opened artifact: ${name}` : `Artifact path: ${file}`;
      if (!rex) return `Artifact: ${file}`;
      const run: PaneRequest["run"] = (open) => open(pagerCommand(file));
      await this.#show(rex, { key, label: `agy: ${name}`, shows: file, cwd: ctx.cwd, focus: true, run }, signal);
      return undefined;
    });
  }

  page(key: PageKey, conversation: PaneConversation | undefined, ctx: PaneContext): Promise<string | undefined> {
    const account = this.#options.accounts.active(conversation?.accountId);
    const folder = account?.appDataDir ?? agyAppDataDir();
    return this.#opening(key, async (signal) => {
      try {
        const address = await this.#pages.open(key, folder, conversation?.id ?? "", signal);
        const rex = await this.#rex(ctx);
        if (signal.aborted) return undefined;
        await openOutside(this.#exec, address, rex);
        return `${PAGE_NAMES[key]}: ${address}`;
      } catch (error) {
        if (signal.aborted) return undefined;
        throw new Error(`${PAGE_NAMES[key]} failed: ${errorMessage(error)}`);
      }
    });
  }

  close(...keys: readonly PaneKey[]): Promise<boolean> {
    return this.#close((key) => keys.some((wanted) => wanted === key));
  }

  /** Closes what belongs to a conversation; a file the user reads stays. */
  async closeConversation(): Promise<void> {
    await this.#close((key) => key !== "agy-artifact");
  }

  async closeAll(): Promise<void> {
    await this.#close(() => true);
  }

  async #opening<T>(key: PaneKey | PageKey, open: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const opening = { key, off: new AbortController() };
    this.#openings.add(opening);
    try {
      return await open(opening.off.signal);
    } finally {
      this.#openings.delete(opening);
    }
  }

  async #close(isMeant: (key: PaneKey | PageKey) => boolean): Promise<boolean> {
    const opening = [...this.#openings].filter(({ key }) => isMeant(key));
    for (const { off } of opening) off.abort();
    this.#pages.close(isMeant);
    const rex = RexClient.fromEnvironment(this.#exec);
    if (!rex || !(opening.length || [...this.#open.keys()].some(isMeant))) return false;
    const strip = new SideStrip(rex);
    return strip.exclusively(async () => {
      let isClosed = false;
      for (const [key, { block }] of this.#open) {
        if (!isMeant(key)) continue;
        if (await strip.close(block)) isClosed = true;
        // One that could not be closed still stands there, and is closed the next time.
        if (!rex.owns(block)) this.#open.delete(key);
      }
      return isClosed;
    });
  }

  async #rex({ mode }: PaneContext): Promise<RexClient | undefined> {
    const rex = mode === "tui" ? RexClient.fromEnvironment(this.#exec) : undefined;
    return rex && (await rex.current()) ? rex : undefined;
  }

  async #show(rex: RexClient, { key, label, shows, cwd, focus, run }: PaneRequest, signal: AbortSignal): Promise<void> {
    const strip = new SideStrip(rex);
    await strip.exclusively(async () => {
      if (signal.aborted) return;
      const known = this.#open.get(key);
      const isOpen = known !== undefined && strip.panes(await rex.view()).includes(known.block);
      if (isOpen && known.shows === shows) {
        if (focus) await rex.focus(known.block);
        return;
      }
      if (isOpen && !(await strip.close(known.block)) && rex.owns(known.block))
        throw new Error(`Rex could not close the pane "${label}" that is open. Close it, then try again.`);
      this.#open.delete(key);
      const block = await run((command) => strip.open({ label, command, cwd, focus }));
      this.#open.set(key, { block, shows });
    });
  }

  /** In tmux where there is one, so that the pane can be read-only; else in the pane itself. */
  async #runView(
    rex: RexClient,
    view: AgyView,
    conversation: PaneConversation,
    cwd: string,
    open: (command: readonly string[]) => Promise<string>,
  ): Promise<string> {
    const { timing } = this.#options;
    const agy = this.#agy(conversation);
    const tmux = new TmuxView(this.#exec, view, conversation.id);
    if (view.isReadOnly && (await tmux.exists())) return open(tmux.attachCommand);
    if (view.isReadOnly && (await tmux.start(agy, cwd))) {
      void showView(tmux, view, timing);
      return open(tmux.attachCommand).catch(async (error: unknown) => {
        await tmux.end();
        throw error;
      });
    }
    const block = await open(agy);
    void showView(rexScreen(rex, block), view, timing);
    return block;
  }

  /** agy itself on a conversation, with the sign-in and the data of its account. */
  #agy({ id, accountId }: PaneConversation): string[] {
    const { cli, accounts } = this.#options;
    const agy = [cli.absoluteBinary, "--conversation", id];
    const account = accounts.active(accountId);
    if (!account) return agy;
    const { unset, set } = account.environmentChanges();
    const assignments = Object.entries(set).map(([name, value]) => `${name}=${value}`);
    return ["env", ...unset.flatMap((name) => ["-u", name]), ...assignments, ...agy];
  }

  async #diffSummary(cwd: string): Promise<string> {
    const { code, stdout } = await this.#exec("git", ["-C", cwd, "diff", "--stat"], { timeout: 10_000 });
    if (code !== 0) return "No git diff available.";
    return stdout.trim() || "Working tree has no unstaged git diff.";
  }
}
