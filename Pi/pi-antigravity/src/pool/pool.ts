import { randomUUID } from "node:crypto";
import type { Account } from "../accounts/account.ts";
import type { Accounts } from "../accounts/accounts.ts";
import type { AcpConnection, SessionSetup } from "../acp/connection.ts";
import { AcpAuthError, isSessionNotFoundError } from "../acp/errors.ts";
import type { TurnHandle } from "../acp/turn-types.ts";
import type { AcpAvailableCommand, AcpContentBlock, ConversationListener, ConversationRef } from "../acp/types.ts";
import type { AgyCli } from "../agy/cli.ts";
import type { AcpProfile } from "../agy/types.ts";
import type { McpEndpointInfo } from "../bridge/types.ts";
import { carrierPrompt } from "../carrier/agent.ts";
import { sweepCarrierHomes } from "../carrier/home.ts";
import { bridgeServers } from "../carrier/launch.ts";
import { errorMessage } from "../kit/text.ts";
import type { AgyMode, SettingsReader } from "../settings.ts";
import { within } from "../system/timer.ts";
import { entryFor } from "../values.ts";
import { ConversationOpener } from "./conversations.ts";
import { AcpStrictCarrierError, AgyUpdateRequiredError, CommandNotOfferedError } from "./errors.ts";
import { Launcher, type ProfileProcesses } from "./launcher.ts";
import { sweepAcpLogs } from "./logs.ts";
import { OrchestrationProcesses } from "./orchestration.ts";
import { StrictCarriers, type StrictCarrier } from "./strict-carriers.ts";
import type { AccountPoolStatus, AsideRequest, BoundSession, StrictPrompt, TurnRequest } from "./types.ts";

/** Longer than a process gets to end by itself. */
const STOP_MS = 1_500;

interface ToolBridge {
  /** Where it listens; null when it could not start. */
  ready(): Promise<McpEndpointInfo | null>;
  /** While a side question runs, its calls must not run in the turn it was forked from. */
  setAsideFork(agySessionId: string, running: boolean): void;
}

interface PoolOptions {
  readonly settings: SettingsReader;
  readonly accounts: Pick<Accounts, "find" | "ids">;
  readonly cli: AgyCli;
  readonly bridge: ToolBridge;
  readonly listener: ConversationListener;
  readonly homesDir?: string;
  readonly orchestrationQuietMs?: number;
}

interface Connected {
  readonly connection: AcpConnection;
  readonly carrier?: StrictCarrier;
}

type Bound = Connected & { readonly session: BoundSession };

/** The agy processes of every account, kept warm: starting one, signing in and loading its models takes seconds. */
export class AcpPool {
  readonly #options: PoolOptions;
  readonly #launcher: Launcher;
  readonly #carriers: StrictCarriers;
  readonly #orchestration: OrchestrationProcesses;
  readonly #opener = new ConversationOpener();
  readonly #turns = new Map<string, { handle: TurnHandle; accountId: string }>();
  readonly #lastPrompts = new Map<string, StrictPrompt>();
  /** Aborted when an account's processes are ended, so that a turn that is about to start then starts no new ones. */
  readonly #ends = new Map<string, AbortController>();
  #disposed = false;

  constructor(options: PoolOptions) {
    const { settings, accounts, cli, listener, homesDir, orchestrationQuietMs } = options;
    this.#options = options;
    this.#launcher = new Launcher(settings, cli, listener);
    this.#carriers = new StrictCarriers(this.#launcher, homesDir);
    this.#orchestration = new OrchestrationProcesses(
      this.#launcher,
      (accountId) =>
        [...this.#turns.values()].some(
          (turn) => turn.accountId === accountId && turn.handle.profile === "orchestration",
        ),
      orchestrationQuietMs,
    );
    sweepCarrierHomes(homesDir);
    sweepAcpLogs(accounts.ids);
  }

  activeTurn(piSessionId: string): TurnHandle | undefined {
    return this.#turns.get(piSessionId)?.handle;
  }

  /** Of the account's last turn, to predict the next. Never another account's: its prompt and tools are a stranger's. */
  lastStrictPrompt(accountId: string): StrictPrompt | undefined {
    return this.#lastPrompts.get(accountId);
  }

  /** Starts the carrier the next turn needs, and with `standby` opens a conversation on it. A failure shows with the turn. */
  async prewarm(
    accountId: string,
    cwd: string,
    { systemPrompt, bridgeTools }: StrictPrompt,
    standby: boolean,
  ): Promise<void> {
    try {
      const carrier = await this.#carriers.get({
        account: this.#account(accountId),
        cwd,
        endpoint: await this.#options.bridge.ready(),
        tools: bridgeTools,
      });
      if (this.#disposed || !this.#carriers.isCurrent(carrier)) return;
      if (standby) await carrier.openStandby({ cwd, mcpServers: [], prompt: carrierPrompt(systemPrompt) });
      else await carrier.connection.bootBackend(cwd);
    } catch {
      // The turn starts what it needs itself.
    }
  }

  async startTurn(request: TurnRequest): Promise<TurnHandle> {
    if (this.#disposed) throw new Error("AcpPool has been disposed");
    const ended = entryFor(this.#ends, request.accountId, () => new AbortController()).signal;
    const signal = request.signal ? AbortSignal.any([request.signal, ended]) : ended;
    const { connection, carrier, session } = await this.#bind(request, signal);
    const { command } = request;
    const offered =
      command === undefined || signal.aborted ? undefined : await connection.listedCommands(session.sessionId);
    const isRefused = offered !== undefined && !offered.some(({ name }) => name === command);
    if (signal.aborted || isRefused) {
      // Nothing is sent, or the run ended while AGY opened the conversation; a new one holds nothing and is closed again.
      if (session.fresh) void connection.closeSession(session.sessionId).catch(() => undefined);
      signal.throwIfAborted();
      throw new CommandNotOfferedError(command ?? "", offered ?? []);
    }
    request.onSessionBound?.(session);
    const replaced = session.fresh && (request.agySessionId !== undefined || session.profile !== request.profile);
    const promptBlocks = (replaced && request.resolveFreshPromptBlocks?.()) || request.promptBlocks;
    const handle: TurnHandle = this.#run(connection, session.sessionId, promptBlocks, request.signal, () => {
      if (carrier) {
        carrier.turns--;
        carrier.lastUsedAt = Date.now();
      }
      if (this.activeTurn(request.piSessionId) === handle) this.#turns.delete(request.piSessionId);
    });
    if (carrier) {
      carrier.turns++;
      if (!request.oneOff) this.#remember(carrier, request);
    }
    this.#turns.set(request.piSessionId, { handle, accountId: request.accountId });
    return handle;
  }

  /** Asks in a fork of an open conversation, with its prompt, so that AGY reads what they share from the cache. */
  async askAside({ conversation, cwd, promptBlocks, signal, onForked }: AsideRequest): Promise<TurnHandle | undefined> {
    const connection = this.#holder(conversation);
    if (this.#disposed || !connection) return undefined;
    const { bridge } = this.#options;
    const prompt = connection.promptOf(conversation.id);
    const setup = { ...(await this.#setup(conversation.profile, cwd)), ...(prompt ? { prompt } : {}) };
    const forked = await connection.forkSession(conversation.id, setup);
    if (!forked) return undefined;
    bridge.setAsideFork(forked, true);
    onForked?.(forked);
    return this.#run(connection, forked, promptBlocks, signal, () => {
      bridge.setAsideFork(forked, false);
      void this.closeSession({ ...conversation, id: forked });
    });
  }

  /** Branches a conversation for a Pi fork, after the turn that holds `messageId` if one is given. */
  async forkSession(
    { id, profile, accountId }: ConversationRef,
    cwd: string,
    messageId?: string,
  ): Promise<string | undefined> {
    const account = this.#options.accounts.find(accountId);
    if (this.#disposed || !account) return undefined;
    const connection =
      this.#processes(profile).holder(accountId, id) ??
      (profile === "strict"
        ? this.#carriers.latest(accountId)?.connection
        : await this.#orchestration.get(account, cwd, this.#skipPermissions()));
    return connection?.forkSession(id, await this.#setup(profile, cwd), messageId);
  }

  /** What AGY offers in a conversation that is open; undefined for another, and as long as AGY has not said. */
  commandsOf(conversation: ConversationRef): readonly AcpAvailableCommand[] | undefined {
    return this.#holder(conversation)?.commandsOf(conversation.id);
  }

  /** The commands of AGY's own profile in a folder. Where no conversation was open yet, one is opened just to ask. */
  async commands(accountId: string, cwd: string): Promise<readonly AcpAvailableCommand[] | undefined> {
    const connection = await this.#orchestration.get(this.#account(accountId), cwd, this.#skipPermissions());
    return connection.commandsIn(cwd);
  }

  /** Frees a conversation. It stays on disk, and is opened again when a turn needs it. */
  async closeSession(conversation: ConversationRef): Promise<void> {
    await this.#holder(conversation)
      ?.closeSession(conversation.id)
      .catch(() => undefined);
  }

  /** Whether a process has the conversation open; its agents work only as long. */
  isOpen(conversation: ConversationRef): boolean {
    return this.#holder(conversation) !== undefined;
  }

  status(accountId: string): AccountPoolStatus {
    return { strict: this.#carriers.status(accountId), orchestration: this.#orchestration.status(accountId) };
  }

  orchestrationBusy(accountId: string): boolean {
    return this.#orchestration.isBusy(accountId);
  }

  /** Ends what runs for an account: its sign-in changed, or it is gone. */
  async disposeAccount(accountId: string): Promise<void> {
    this.#ends.get(accountId)?.abort(new Error(`The sign-in of ${accountId} changed while the turn was starting`));
    this.#ends.delete(accountId);
    const turns = [...this.#turns].filter(([, turn]) => turn.accountId === accountId);
    for (const [piSessionId] of turns) this.#turns.delete(piSessionId);
    await Promise.allSettled(turns.map(([, { handle }]) => handle.cancel()));
    this.#lastPrompts.delete(accountId);
    await this.#stop(accountId);
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#launcher.close();
    for (const end of this.#ends.values()) end.abort(new Error("AcpPool has been disposed"));
    const turns = [...this.#turns.values()];
    this.#turns.clear();
    await Promise.allSettled(turns.map(({ handle }) => handle.cancel()));
    await this.#stop();
  }

  /** Waits for the processes to end, as long as they may take: when Pi exits, nobody ends a stubborn one any more. */
  async #stop(accountId?: string): Promise<void> {
    this.#launcher.stop(accountId);
    await within(STOP_MS, Promise.all([this.#carriers.stop(accountId), this.#orchestration.stop(accountId)]));
  }

  /** An account another Pi window removed meanwhile fails the turn, instead of using another one's identity and quota. */
  #account(accountId: string): Account {
    const account = this.#options.accounts.find(accountId);
    if (account) return account;
    throw new Error(
      `Antigravity account ${accountId} is no longer configured. Run /agy accounts, or select another model with /model.`,
    );
  }

  #processes(profile: AcpProfile): ProfileProcesses {
    return profile === "strict" ? this.#carriers : this.#orchestration;
  }

  #holder({ id, profile, accountId }: ConversationRef): AcpConnection | undefined {
    return this.#processes(profile).holder(accountId, id);
  }

  /** The carrier has Pi's tools in its home; the other profile gets them with each session. */
  async #setup(profile: AcpProfile, cwd: string, piSessionId?: string): Promise<SessionSetup> {
    const mcpServers =
      profile === "orchestration" ? bridgeServers(await this.#options.bridge.ready(), piSessionId) : [];
    return { cwd, mcpServers };
  }

  #run(
    connection: AcpConnection,
    sessionId: string,
    promptBlocks: AcpContentBlock[],
    signal: AbortSignal | undefined,
    onDone: () => void,
  ): TurnHandle {
    const { settings } = this.#options;
    return connection.startTurn({
      id: randomUUID(),
      sessionId,
      promptBlocks,
      ...(signal ? { signal } : {}),
      timeoutMin: settings.get("acp.turnTimeoutMin"),
      inactivityMin: settings.get("acp.inactivityTimeoutMin"),
      steerMode: settings.get("steer.mode"),
      onDone,
    });
  }

  #remember(carrier: StrictCarrier, { systemPrompt = "", bridgeTools = [] }: TurnRequest): void {
    this.#carriers.markServed(carrier);
    this.#lastPrompts.set(carrier.accountId, { systemPrompt, bridgeTools });
  }

  /** A dead process is replaced once; a conversation AGY closed is opened once more before a new one takes its place. */
  async #bind(request: TurnRequest, signal: AbortSignal): Promise<Bound> {
    let { profile, agySessionId: wanted } = request;
    for (let attempt = 0; ; attempt++) {
      const connected: Connected = await this.#connect(profile, request, signal);
      const { connection } = connected;
      // A conversation belongs to its profile: after a fallback to the other one, a new one starts.
      if (connection.profile !== profile) wanted = undefined;
      profile = connection.profile;
      let opened: Pick<BoundSession, "sessionId" | "fresh"> | undefined;
      try {
        signal.throwIfAborted();
        const setup = await this.#turnSetup(connected, request);
        const reopened = wanted && (await this.#reopen(connected, wanted, setup, signal));
        opened = { sessionId: reopened || (await this.#newConversation(connected, wanted, setup)), fresh: !reopened };
        const { model, effort, mode } = request;
        const applied = await connection.configure(opened.sessionId, { model, mode, ...(effort ? { effort } : {}) });
        return { ...connected, session: { ...opened, profile, ...(applied ? { effort: applied } : {}) } };
      } catch (error) {
        signal.throwIfAborted();
        if (!connection.alive && !(error instanceof AcpAuthError)) {
          if (attempt > 0) throw error;
          connected.carrier?.stop();
          continue;
        }
        if (attempt > 1 || !opened || !isSessionNotFoundError(error)) throw error;
        connection.drop(opened.sessionId);
        if (opened.fresh || attempt > 0) wanted = undefined;
      }
    }
  }

  async #turnSetup(
    { carrier }: Connected,
    { cwd, piSessionId, systemPrompt = "" }: TurnRequest,
  ): Promise<SessionSetup> {
    if (carrier) return { cwd, mcpServers: [], prompt: carrierPrompt(systemPrompt) };
    return this.#setup("orchestration", cwd, piSessionId);
  }

  /** The conversation asked for, open here with the turn's prompt; undefined when AGY no longer has it. */
  async #reopen(
    { connection, carrier }: Connected,
    wanted: string,
    setup: SessionSetup,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (connection.holds(wanted, setup.prompt)) return wanted;
    if (carrier) {
      // Only one agy process may go on with a conversation: the one that had it before the tools changed lets go of it.
      const holder = this.#carriers.holder(carrier.accountId, wanted);
      if (holder && holder !== connection) await holder.closeSession(wanted).catch(() => undefined);
    }
    return this.#opener.open(connection, wanted, setup, signal);
  }

  async #newConversation(
    { connection, carrier }: Connected,
    wanted: string | undefined,
    setup: SessionSetup,
  ): Promise<string> {
    const standby = wanted ? undefined : await carrier?.takeStandby(setup.cwd);
    const ready = standby && (await this.#opener.prompt(connection, standby, setup));
    return ready ?? connection.newSession(setup);
  }

  /** The process for a turn. When the carrier cannot start, the other profile takes over only if the user chose that. */
  #skipPermissions(mode: AgyMode = this.#options.settings.get("acp.mode")): boolean {
    return mode === "always-proceed";
  }

  async #connect(
    profile: AcpProfile,
    { accountId, cwd, bridgeTools, mode }: TurnRequest,
    signal: AbortSignal,
  ): Promise<Connected> {
    const account = this.#account(accountId);
    if (profile === "strict") {
      try {
        const endpoint = await this.#options.bridge.ready();
        const carrier = await this.#carriers.get({
          account,
          cwd,
          endpoint,
          ...(bridgeTools ? { tools: bridgeTools } : {}),
        });
        return { connection: carrier.connection, carrier };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof AcpAuthError || error instanceof AgyUpdateRequiredError) throw error;
        if (!this.#options.settings.get("acp.strictFallback")) throw new AcpStrictCarrierError(errorMessage(error));
      }
    }
    return { connection: await this.#orchestration.get(account, cwd, this.#skipPermissions(mode)) };
  }
}
