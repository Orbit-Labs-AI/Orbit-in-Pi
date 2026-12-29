import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import { parseAccountSessionKey } from "./accounts/account.ts";
import { Accounts } from "./accounts/accounts.ts";
import { AccountProviders } from "./accounts/providers.ts";
import { AgyCli } from "./agy/cli.ts";
import { AgyOwnSettings } from "./agy/settings.ts";
import { PiHost } from "./host.ts";
import { IDENTITY } from "./identity.ts";
import { HOST_JSON_BYTES, readJsonRecord } from "./kit/json.ts";
import { lazy } from "./kit/lazy.ts";
import type { SavedPanes } from "./kit/rex/saved.ts";
import { errorMessage } from "./kit/text.ts";
import { ModelCatalog } from "./models/catalog.ts";
import type { Runtime } from "./runtime/runtime.ts";
import { piSessionIdOf } from "./sessions/active.ts";
import { AgySettings } from "./settings.ts";
import { sessionsPath } from "./state/paths.ts";
import { within } from "./system/timer.ts";
import { emptyMessage } from "./turns/message.ts";

const savedModule = lazy(() => import("./kit/rex/saved.ts"), "tui");
const runtimeModule = lazy(() => import("./runtime/runtime.ts"));

/** What every release finds of another in the process, and needs to end it. */
interface KeptPlugin {
  readonly version?: string;
  readonly facade: { dispose(options: { readonly preserveForReload: boolean }): Promise<void> };
}

const KEPT = Symbol.for("orbit.pi-antigravity.runtime");
const registry: Record<symbol, unknown> = globalThis;

const END_MS = 10_000;

/** A reload makes the class anew, so it tells nothing here; the version does, and a field releases before 0.0.25 lack. */
const isSameRelease = (known: KeptPlugin | undefined): known is Plugin =>
  known?.version === IDENTITY.version && "providers" in known;

/** Whether this Pi answers once and ends, as Pi itself decides it: too soon for work in the background. */
export function isShortRun(argv: readonly string[] = process.argv.slice(2)): boolean {
  if (argv.includes("--mode") && argv[argv.indexOf("--mode") + 1] === "rpc") return false;
  const asksOnce = argv.some((argument) => /^(?:-p|--print|--list-models(?:=.*)?)$/.test(argument));
  return asksOnce || !process.stdin.isTTY || !process.stdout.isTTY;
}

/** Accounts and models at once; the runtime, which starts AGY, when something needs it. It outlives reloads. */
export class Plugin implements KeptPlugin {
  readonly version = IDENTITY.version;
  readonly host: PiHost;
  readonly settings = new AgySettings();
  readonly accounts = new Accounts(this.settings);
  readonly cli = new AgyCli(this.settings);
  readonly catalog = new ModelCatalog({ cli: this.cli, environment: () => this.accounts.lister?.environment() });
  readonly providers: AccountProviders;
  readonly facade: KeptPlugin["facade"] = {
    dispose: async (options) => {
      await this.#loading?.catch(() => undefined);
      await this.#runtime?.dispose(options);
    },
  };
  #runtime: Runtime | undefined;
  #loading: Promise<Runtime> | undefined;
  #missed: { event: SessionStartEvent; saved: SavedPanes | undefined } | undefined;

  private constructor(pi: ExtensionAPI) {
    this.host = new PiHost(pi);
    this.providers = new AccountProviders({
      accounts: this.accounts,
      catalog: this.catalog,
      cli: this.cli,
      stream: (model, context, options) => this.#stream(model, context, options),
      pi: () => this.host.pi,
      endProcesses: async (accountId) => this.#runtime?.pool.disposeAccount(accountId),
      notify: (message) => this.host.session.notify(message),
    });
    this.catalog.onRefresh(() => this.providers.sync());
    this.settings.subscribe((keys) => {
      if (!keys.includes("acp.mode") || this.settings.get("acp.mode") !== "default") return;
      const account = this.accounts.active(this.host.session.context?.model?.provider);
      const warning = account && new AgyOwnSettings(account.appDataDir).permissionWarning;
      if (warning) this.host.session.notify(warning, "warning");
    });
  }

  /** The plugin for a session: the one that is there, or a new one. One of another release ends first. */
  static async for(pi: ExtensionAPI): Promise<Plugin> {
    // SAFETY: only this package writes under the key.
    const known = registry[KEPT] as KeptPlugin | undefined;
    if (isSameRelease(known)) {
      known.adopt(pi);
      return known;
    }
    // Before the new one is there: releases up to 0.0.13 clear the place at the end of their shutdown, whoever is in it.
    if (known)
      await within(
        END_MS,
        known.facade.dispose({ preserveForReload: false }).catch(() => undefined),
      );
    delete registry[KEPT];
    return new Plugin(pi);
  }

  get runtime(): Runtime | undefined {
    return this.#runtime;
  }

  async load(): Promise<Runtime> {
    if (this.#runtime) return this.#runtime;
    this.#loading ??= this.#start().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  async sessionStarted(event: SessionStartEvent, ctx: ExtensionContext): Promise<void> {
    this.host.session.attach(ctx);
    const saved =
      ctx.mode === "tui" && process.env.REX_BLOCK ? (await savedModule()).SavedPanes.for(IDENTITY, ctx) : undefined;
    this.#missed = { event, saved };
    if (!this.#runtime && !saved?.pending && !this.accounts.has(ctx.model?.provider) && !this.hasConversations(ctx))
      return;
    await this.#catchUp(await this.load());
  }

  async stop(): Promise<void> {
    await this.facade.dispose({ preserveForReload: false });
  }

  adopt(pi: ExtensionAPI): void {
    this.host.attach(pi);
    this.#runtime?.adopt();
  }

  /** Whether a session had conversations with AGY: a Swarm may still work, and usage may wait for it. */
  hasConversations(ctx: ExtensionContext): boolean {
    const id = piSessionIdOf(ctx);
    // The file has every session's, and most sessions that begin have never asked AGY.
    const hasAsked = ctx.sessionManager
      .getEntries()
      .some(
        (entry) =>
          entry.type === "message" && entry.message.role === "assistant" && this.accounts.has(entry.message.provider),
      );
    if (!hasAsked) return false;
    const keys = Object.keys(readJsonRecord(sessionsPath(), HOST_JSON_BYTES));
    return keys.some((key) => parseAccountSessionKey(key).piSessionId === id);
  }

  async #start(): Promise<Runtime> {
    const { Runtime: AgyRuntime } = await runtimeModule();
    const runtime = new AgyRuntime(this, () => {
      this.#runtime = undefined;
      if (registry[KEPT] === this) delete registry[KEPT];
    });
    this.#runtime = runtime;
    registry[KEPT] = this;
    await this.#catchUp(runtime);
    return runtime;
  }

  /** Tells the runtime of a session that began before it was there. */
  async #catchUp({ events }: Runtime): Promise<void> {
    const [missed, ctx] = [this.#missed, this.host.session.context];
    this.#missed = undefined;
    if (missed && ctx) await events.started(missed.event, ctx, missed.saved);
  }

  #stream(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    this.load().then(
      ({ turns }) => turns.answer(stream, model, context, options),
      (error: unknown) => {
        const failed = { ...emptyMessage(model), stopReason: "error" as const, errorMessage: errorMessage(error) };
        stream.push({ type: "error", reason: "error", error: failed });
        stream.end();
      },
    );
    return stream;
  }
}
