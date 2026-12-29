import type { AcpProfile } from "../agy/types.ts";
import type { JsonRecord } from "../kit/json.ts";
import { errorMessage } from "../kit/text.ts";
import { within } from "../system/timer.ts";
import { asRecord, asString, entryFor, plainObject } from "../values.ts";
import { AgyProcess, type ProcessCommand } from "./agy-process.ts";
import { answerRequest, ClientRequests } from "./client-requests.ts";
import {
  antigravityMeta,
  decodePromptResult,
  decodeSessionNotification,
  decodeSessionResult,
  sessionTitle,
} from "./decode.ts";
import {
  AgyConversationUnavailableError,
  isMethodMissing,
  isSessionNotFoundError,
  translateAcpError,
} from "./errors.ts";
import { JsonRpcResponseError, JsonRpcTimeoutError, type RequestOptions } from "./jsonrpc.ts";
import { SessionOptions, type WantedOptions } from "./session-options.ts";
import type { TurnHandle, TurnUpdate } from "./turn-types.ts";
import { ActiveTurn, type TurnOptions } from "./turn.ts";
import type {
  AcpAvailableCommand,
  AcpCapabilitiesSummary,
  AcpContentBlock,
  AcpMcpServer,
  AcpPromptUsage,
  ConversationListener,
  ConversationRef,
} from "./types.ts";
import { parseAcpUpdate } from "./updates.ts";
import { parseAcpPromptUsage } from "./usage.ts";

const START_TIMEOUT_MS = 30_000;
/** AGY lists the commands of a conversation right after it has opened it; 1.6.4 took 16 ms at most. */
const LISTING_MS = 2_000;

interface ConnectionOptions {
  readonly profile: AcpProfile;
  readonly accountId: string;
  readonly command: ProcessCommand;
  readonly timeoutMs: () => number;
  readonly listener: ConversationListener;
  /** The process is over, also when it was ended on purpose. */
  onEnd?(): void;
}

export interface SessionSetup {
  readonly cwd: string;
  readonly mcpServers: readonly AcpMcpServer[];
  /** Pi's system prompt, which AGY appends to the one of the carrier. */
  readonly prompt?: string;
}

/** What is known of a conversation on this process; updates can come before the request that opens it is answered. */
class Session {
  readonly options: SessionOptions;
  open = false;
  prompt: string | undefined;
  /** While AGY replays its history, what arrives is its past. */
  replaying = false;
  turn: ActiveTurn | undefined;
  requests: ClientRequests | undefined;
  cwd: string | undefined;
  commands: readonly AcpAvailableCommand[] | undefined;
  readonly #listed = Promise.withResolvers<void>();
  #wait: Promise<void> | undefined;

  constructor(options: SessionOptions) {
    this.options = options;
  }

  list(commands: readonly AcpAvailableCommand[]): void {
    this.commands = commands;
    this.#listed.resolve();
  }

  async listing(): Promise<readonly AcpAvailableCommand[] | undefined> {
    if (!this.commands) await (this.#wait ??= within(LISTING_MS, this.#listed.promise));
    return this.commands;
  }
}

export class AcpConnection {
  readonly profile: AcpProfile;
  readonly accountId: string;
  readonly #options: ConnectionOptions;
  readonly #process: AgyProcess;
  readonly #sessions = new Map<string, Session>();
  /** One folder for completion, never for refusing a command. A conversation has its own list. */
  #commands: { cwd: string; commands: readonly AcpAvailableCommand[] } | undefined;
  readonly #discovering = new Map<string, Promise<readonly AcpAvailableCommand[] | undefined>>();
  #agent: { info?: JsonRecord; capabilities?: JsonRecord; antigravity?: JsonRecord } = {};
  #plan: string | undefined;
  #forms = false;
  /** For what AGY sends without naming a session. */
  #lastId: string | undefined;
  #lastUpdateAt = Date.now();
  #booted: Promise<unknown> | undefined;
  #checking: Promise<unknown> | undefined;
  #activity = 0;

  constructor(options: ConnectionOptions) {
    this.profile = options.profile;
    this.accountId = options.accountId;
    this.#options = options;
    this.#process = new AgyProcess(options.command, {
      onRequest: (method, params, signal) => {
        this.#activity++;
        return answerRequest(this.#sessions, this.#forms, method, params, signal);
      },
      onNotification: (method, params) => this.#notified(method, params),
      onEnd: (reason) => {
        for (const { turn } of this.#sessions.values()) turn?.forceFail(`ACP process exited: ${reason}`);
        options.onEnd?.();
      },
    });
  }

  get alive(): boolean {
    return this.#process.alive;
  }

  get pid(): number | undefined {
    return this.#process.pid;
  }

  get exited(): Promise<void> {
    return this.#process.exited;
  }

  get serverVersion(): string | undefined {
    return asString(this.#agent.info?.version);
  }

  /** Whether AGY appends a prompt per session, which one carrier for every prompt needs. */
  get appendsSystemPrompt(): boolean {
    return plainObject(this.#agent.antigravity?.systemPrompt)?.append === true;
  }

  get capabilities(): AcpCapabilitiesSummary {
    const { capabilities, antigravity } = this.#agent;
    return {
      ...(this.serverVersion ? { serverVersion: this.serverVersion } : {}),
      ...(this.#plan ? { plan: this.#plan } : {}),
      ...(asRecord(capabilities?.promptCapabilities).audio === true ? { audioPrompt: true } : {}),
      ...(asRecord(capabilities?.mcpCapabilities).http === true ? { httpMcp: true } : {}),
      ...(antigravity?.autoReview === true ? { autoReview: true } : {}),
    };
  }

  get openSessions(): number {
    return [...this.#sessions.values()].filter(({ open }) => open).length;
  }

  /** How long neither AGY nor an agent of its conversations has done anything; a process that does is at work. */
  get quietMs(): number {
    const open = [...this.#sessions].flatMap(([id, session]) => (session.open ? [this.#ref(id)] : []));
    const agents = open.map((conversation) => this.#options.listener.agentsSeenAt(conversation));
    return Date.now() - Math.max(this.#lastUpdateAt, ...agents);
  }

  has(sessionId: string): boolean {
    return this.#sessions.get(sessionId)?.open === true;
  }

  promptOf(sessionId: string): string | undefined {
    return this.#sessions.get(sessionId)?.prompt;
  }

  /** Whether a conversation is open here, with the prompt a turn needs. */
  holds(sessionId: string, prompt: string | undefined): boolean {
    return this.has(sessionId) && (!prompt || this.promptOf(sessionId) === prompt);
  }

  async start(): Promise<void> {
    this.#forms = this.#options.listener.supportsForms;
    const clientCapabilities = {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      ...(this.#forms ? { elicitation: { form: {} } } : {}),
    };
    const answer = asRecord(
      await this.#request("initialize", { protocolVersion: 1, clientCapabilities }, { timeoutMs: START_TIMEOUT_MS }),
    );
    const [info, capabilities] = [plainObject(answer.agentInfo), plainObject(answer.agentCapabilities)];
    const antigravity = antigravityMeta(capabilities);
    this.#agent = {
      ...(info ? { info } : {}),
      ...(capabilities ? { capabilities } : {}),
      ...(antigravity ? { antigravity } : {}),
    };
  }

  /** AGY signs in and loads its models at the first session request; this one opens nothing and does it early. */
  bootBackend(cwd: string): Promise<unknown> {
    const canList = asRecord(this.#agent.capabilities?.sessionCapabilities).list !== undefined;
    if (this.openSessions || !canList) return Promise.resolve();
    this.#booted ??= this.#request("session/list", { cwd }).catch(() => undefined);
    return this.#booted;
  }

  async newSession(setup: SessionSetup): Promise<string> {
    const id = await this.#open("session/new", setup);
    if (!id) throw new Error("ACP session/new returned no sessionId");
    return id;
  }

  async resumeSession(sessionId: string, setup: SessionSetup): Promise<string> {
    return (await this.#open("session/resume", setup, { sessionId })) ?? sessionId;
  }

  /** The same with a replay of the history, which can go on after a timeout: until AGY answers, all of it is past. */
  async loadSession(sessionId: string, setup: SessionSetup): Promise<string> {
    const replayed = (): void => {
      const session = this.#sessions.get(sessionId);
      if (session) session.replaying = false;
    };
    this.#session(sessionId).replaying = true;
    this.#lastId = sessionId;
    try {
      return (await this.#open("session/load", setup, { sessionId }, replayed)) ?? sessionId;
    } catch (error) {
      if (!(error instanceof JsonRpcTimeoutError)) replayed();
      throw error;
    }
  }

  /** Branches a conversation, after the turn that holds `messageId` if one is given; undefined when AGY cannot. */
  async forkSession(sessionId: string, setup: SessionSetup, messageId?: string): Promise<string | undefined> {
    const meta = messageId ? { jetbrains: { air: { fork: { messageId } } } } : {};
    try {
      return await this.#open("session/fork", setup, { sessionId, meta });
    } catch (error) {
      if (isMethodMissing(error)) return undefined;
      throw error;
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.#sessions.get(sessionId);
    if (session) {
      session.open = false;
      session.requests?.cancel();
    }
    try {
      await this.#request("session/close", { sessionId });
    } finally {
      this.drop(sessionId);
    }
  }

  drop(sessionId: string): void {
    const { turn, replaying, requests } = this.#session(sessionId);
    requests?.cancel();
    this.#sessions.delete(sessionId);
    if (turn || replaying) Object.assign(this.#session(sessionId), { turn, replaying });
  }

  commandsOf(sessionId: string): readonly AcpAvailableCommand[] | undefined {
    return this.#sessions.get(sessionId)?.commands;
  }

  /** Those of a conversation that has just been opened; undefined when AGY lists nothing in time. */
  listedCommands(sessionId: string): Promise<readonly AcpAvailableCommand[] | undefined> {
    return this.#session(sessionId).listing();
  }

  /** Completions on successive keystrokes share one request while AGY is starting. */
  async commandsIn(cwd: string): Promise<readonly AcpAvailableCommand[] | undefined> {
    if (this.#commands?.cwd === cwd) return this.#commands.commands;
    return entryFor(this.#discovering, cwd, () => this.#discover(cwd).finally(() => this.#discovering.delete(cwd)));
  }

  async #discover(cwd: string): Promise<readonly AcpAvailableCommand[] | undefined> {
    const id = await this.newSession({ cwd, mcpServers: [] });
    try {
      return await this.listedCommands(id);
    } finally {
      void this.closeSession(id).catch(() => undefined);
    }
  }

  /** Sets model, effort and mode where they differ; returns the effort that applies. */
  async configure(sessionId: string, wanted: WantedOptions): Promise<string | undefined> {
    // The pool can replace a dead process here, before the next prompt has been sent.
    if (this.#checking) await this.#checking;
    if (!this.alive) throw new Error("ACP connection closed before the turn; try your request again.");
    return this.#session(sessionId).options.sync(wanted);
  }

  startTurn(options: TurnOptions): TurnHandle {
    const session = this.#session(options.sessionId);
    session.turn?.forceFail("superseded by a new turn on the same session");
    this.#lastId = options.sessionId;
    const { listener } = this.#options;
    const conversation = this.#ref(options.sessionId);
    const turn: ActiveTurn = new ActiveTurn(
      this.profile,
      {
        ...options,
        agentsSeenAt: () => listener.agentsSeenAt(conversation),
        onQuiet: (quiet) => listener.quiet(conversation, quiet),
        onDone: () => {
          const current = this.#session(options.sessionId);
          if (current.turn === turn) {
            current.turn = undefined;
            current.requests?.finishTurn();
          }
          options.onDone?.();
        },
      },
      {
        prompt: (sessionId, blocks) => this.#prompt(sessionId, blocks),
        cancel: (sessionId) => {
          session.requests?.cancel();
          this.#process.notify("session/cancel", { sessionId });
        },
        check: () => this.#check(),
      },
    );
    session.turn = turn;
    return turn;
  }

  kill(): void {
    this.#process.end("ACP connection killed");
  }

  /** A late cancellation alone says nothing about other conversations on the process. Any answer proves it lives. */
  #check(): void {
    if (this.#checking || !this.alive) return;
    const before = this.#activity;
    this.#checking = this.#request("session/list", { cwd: this.#options.command.cwd })
      .catch((error: unknown) => {
        if (error instanceof JsonRpcTimeoutError && this.#activity === before)
          this.#process.end("AGY stopped responding; try your request again.", true);
      })
      .finally(() => {
        this.#checking = undefined;
      });
  }

  #session(id: string): Session {
    return entryFor(this.#sessions, id, () => {
      const send = (configId: string, value: string): Promise<unknown> =>
        this.#request("session/set_config_option", { sessionId: id, configId, value });
      return new Session(new SessionOptions(send));
    });
  }

  #ref(id: string): ConversationRef {
    return { id, profile: this.profile, accountId: this.accountId };
  }

  async #open(
    method: string,
    { cwd, mcpServers, prompt }: SessionSetup,
    { sessionId, meta = {} }: { sessionId?: string; meta?: JsonRecord } = {},
    onLateAnswer?: () => void,
  ): Promise<string | undefined> {
    const antigravity = {
      ...(mcpServers.length ? { eagerMcpServers: mcpServers.map(({ name }) => name) } : {}),
      ...(prompt ? { systemPrompt: { append: prompt } } : {}),
    };
    const _meta = { ...meta, ...(Object.keys(antigravity).length ? { antigravity } : {}) };
    const params = {
      ...(sessionId ? { sessionId } : {}),
      cwd,
      mcpServers,
      ...(Object.keys(_meta).length ? { _meta } : {}),
    };
    const result = decodeSessionResult(
      await this.#request(method, params, {
        timeoutMs: this.#options.timeoutMs(),
        ...(onLateAnswer ? { onLateAnswer } : {}),
      }),
    );
    const id = result.sessionId ?? (method === "session/fork" ? undefined : sessionId);
    if (!id) return undefined;
    if (sessionId && method !== "session/fork") {
      this.#session(sessionId).replaying = false;
      if (id !== sessionId) this.drop(sessionId);
    }
    const session = this.#session(id);
    session.requests?.cancel();
    session.requests = new ClientRequests(this.#options.listener, this.#ref(id), session.options);
    session.open = true;
    session.cwd = cwd;
    session.prompt = prompt;
    if (session.commands) this.#commands = { cwd, commands: session.commands };
    session.options.adopt(result.configOptions);
    this.#lastId = id;
    this.#plan = result.planTier ?? this.#plan;
    return id;
  }

  async #request(method: string, params: object, options?: RequestOptions): Promise<unknown> {
    if (!this.alive) throw new Error(`ACP connection (${this.accountId}:${this.profile}) is not running`);
    try {
      const answer = await this.#process.request(method, params, options ?? { timeoutMs: this.#options.timeoutMs() });
      this.#activity++;
      return answer;
    } catch (error) {
      if (error instanceof JsonRpcResponseError) this.#activity++;
      throw translateAcpError(method, error, this.accountId);
    }
  }

  async #prompt(sessionId: string, prompt: AcpContentBlock[]): Promise<{ stopReason: string; usage?: AcpPromptUsage }> {
    this.#sessions.get(sessionId)?.requests?.resume();
    let answer: unknown;
    try {
      answer = await this.#request("session/prompt", { sessionId, prompt }, {});
    } catch (error) {
      if (!isSessionNotFoundError(error)) throw error;
      // AGY closed it meanwhile. Still taken for open, it would fail every later turn the same way.
      this.drop(sessionId);
      throw new AgyConversationUnavailableError(errorMessage(error));
    }
    const { stopReason, usage: raw } = decodePromptResult(answer);
    const usage = parseAcpPromptUsage(raw);
    return { stopReason, ...(usage ? { usage } : {}) };
  }

  #notified(method: string, params: unknown): void {
    this.#activity++;
    if (method !== "session/update") return;
    this.#lastUpdateAt = Date.now();
    const { sessionId = this.#lastId, update } = decodeSessionNotification(params);
    if (!sessionId) return;
    const session = this.#session(sessionId);
    if (update?.sessionUpdate === "config_option_update") session.options.adopt(update.configOptions);
    const event = parseAcpUpdate(update);
    if (event?.type === "available_commands") {
      session.list(event.commands);
      if (session.cwd) this.#commands = { cwd: session.cwd, commands: event.commands };
      return;
    }
    const isNews = event?.type !== "mode_update" || session.options.modeChanged(event.mode);
    if (session.replaying) return;
    const title = sessionTitle(update);
    if (title) this.#options.listener.title(this.#ref(sessionId), title);
    if (event && isNews) this.#deliver(sessionId, session, event);
  }

  #deliver(sessionId: string, session: Session, event: TurnUpdate): void {
    const { turn } = session;
    const { listener } = this.#options;
    const conversation = this.#ref(sessionId);
    if (event.type === "usage_update" && event.size) listener.contextWindow(conversation, event.size);
    if (turn && !turn.settled) {
      session.requests?.track(event);
      turn.pushUpdate(event);
    } else if (!["user_chunk", "usage_update"].includes(event.type)) listener.betweenTurns(conversation, event);
  }
}
