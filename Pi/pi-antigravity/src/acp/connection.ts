import type { AcpProfile } from "../agy/types.ts";
import type { JsonRecord } from "../kit/json.ts";
import { errorMessage } from "../kit/text.ts";
import { asRecord, asString, entryFor, plainObject } from "../values.ts";
import { AgyProcess, type ProcessCommand } from "./agy-process.ts";
import {
  antigravityMeta,
  decodePromptResult,
  decodeSessionNotification,
  decodeSessionResult,
  parsePermissionRequest,
  sessionTitle,
} from "./decode.ts";
import {
  AgyConversationUnavailableError,
  isMethodMissing,
  isSessionNotFoundError,
  translateAcpError,
} from "./errors.ts";
import { JsonRpcTimeoutError, type RequestOptions } from "./jsonrpc.ts";
import { SessionOptions, type WantedOptions } from "./session-options.ts";
import type { TurnHandle } from "./turn-types.ts";
import { ActiveTurn, type TurnOptions } from "./turn.ts";
import type {
  AcpAvailableCommand,
  AcpCapabilitiesSummary,
  AcpContentBlock,
  AcpMcpServer,
  AcpPermissionOption,
  AcpPromptUsage,
  AcpUpdateEvent,
  ConversationListener,
  ConversationRef,
} from "./types.ts";
import { parseAcpUpdate } from "./updates.ts";
import { parseAcpPromptUsage } from "./usage.ts";

const START_TIMEOUT_MS = 30_000;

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
  commands: AcpAvailableCommand[] | undefined;

  constructor(options: SessionOptions) {
    this.options = options;
  }
}

function denied(options: readonly AcpPermissionOption[]): object {
  const optionId = options.find(({ kind }) => kind?.startsWith("reject"))?.optionId;
  return { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
}

export class AcpConnection {
  readonly profile: AcpProfile;
  readonly accountId: string;
  readonly #options: ConnectionOptions;
  readonly #process: AgyProcess;
  readonly #sessions = new Map<string, Session>();
  #agent: { info?: JsonRecord; capabilities?: JsonRecord; antigravity?: JsonRecord } = {};
  #plan: string | undefined;
  /** For what AGY sends without naming a session. */
  #lastId: string | undefined;
  #lastUpdateAt = Date.now();
  #booted: Promise<unknown> | undefined;

  constructor(options: ConnectionOptions) {
    this.profile = options.profile;
    this.accountId = options.accountId;
    this.#options = options;
    this.#process = new AgyProcess(options.command, {
      onRequest: (method, params) => this.#answer(method, params),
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

  /** How long AGY has not reported anything; a process that reports is at work. */
  get quietMs(): number {
    return Date.now() - this.#lastUpdateAt;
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
    const clientCapabilities = { fs: { readTextFile: false, writeTextFile: false }, terminal: false };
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
    try {
      await this.#request("session/close", { sessionId });
    } finally {
      this.drop(sessionId);
    }
  }

  drop(sessionId: string): void {
    const { turn, replaying } = this.#session(sessionId);
    this.#sessions.delete(sessionId);
    if (turn || replaying) Object.assign(this.#session(sessionId), { turn, replaying });
  }

  /** Sets model, effort and mode where they differ; returns the effort that applies. */
  configure(sessionId: string, wanted: WantedOptions): Promise<string | undefined> {
    return this.#session(sessionId).options.sync(wanted);
  }

  startTurn(options: TurnOptions): TurnHandle {
    const session = this.#session(options.sessionId);
    // AGY can list commands before Pi binds the conversation. A profile switch also changes which list Pi needs.
    if (session.commands) this.#options.listener.commands(this.#ref(options.sessionId), session.commands);
    session.turn?.forceFail("superseded by a new turn on the same session");
    this.#lastId = options.sessionId;
    const turn: ActiveTurn = new ActiveTurn(
      this.profile,
      {
        ...options,
        onDone: () => {
          const current = this.#session(options.sessionId);
          if (current.turn === turn) current.turn = undefined;
          options.onDone?.();
        },
      },
      {
        prompt: (sessionId, blocks) => this.#prompt(sessionId, blocks),
        cancel: (sessionId) => this.#process.notify("session/cancel", { sessionId }),
      },
    );
    session.turn = turn;
    return turn;
  }

  kill(): void {
    this.#process.end("ACP connection killed");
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
    session.open = true;
    session.prompt = prompt;
    session.options.adopt(result.configOptions);
    this.#lastId = id;
    this.#plan = result.planTier ?? this.#plan;
    return id;
  }

  async #request(method: string, params: object, options?: RequestOptions): Promise<unknown> {
    if (!this.alive) throw new Error(`ACP connection (${this.accountId}:${this.profile}) is not running`);
    try {
      return await this.#process.request(method, params, options ?? { timeoutMs: this.#options.timeoutMs() });
    } catch (error) {
      throw translateAcpError(method, error, this.accountId);
    }
  }

  async #prompt(sessionId: string, prompt: AcpContentBlock[]): Promise<{ stopReason: string; usage?: AcpPromptUsage }> {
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

  async #answer(method: string, params: unknown): Promise<unknown> {
    if (method !== "session/request_permission") throw new Error(`client capability not enabled: ${method}`);
    const request = parsePermissionRequest(params);
    const turn = this.#sessions.get(request.sessionId ?? this.#lastId ?? "")?.turn;
    turn?.pauseInactivity();
    try {
      const optionId = await this.#options.listener.permission(request);
      const known = optionId && request.options.some((option) => option.optionId === optionId);
      return known ? { outcome: { outcome: "selected", optionId } } : denied(request.options);
    } catch {
      // A dialog that failed approved nothing.
      return denied(request.options);
    } finally {
      turn?.resumeInactivity();
    }
  }

  #notified(method: string, params: unknown): void {
    if (method !== "session/update") return;
    this.#lastUpdateAt = Date.now();
    const { sessionId = this.#lastId, update } = decodeSessionNotification(params);
    if (!sessionId) return;
    const session = this.#session(sessionId);
    if (update?.sessionUpdate === "config_option_update") session.options.adopt(update.configOptions);
    const event = parseAcpUpdate(update);
    const isNews = event?.type !== "mode_update" || session.options.modeChanged(event.mode);
    if (session.replaying) return;
    const title = sessionTitle(update);
    if (title) this.#options.listener.title(this.#ref(sessionId), title);
    if (event && isNews) this.#deliver(sessionId, session, event);
  }

  #deliver(sessionId: string, session: Session, event: AcpUpdateEvent): void {
    const { turn } = session;
    const { listener } = this.#options;
    const conversation = this.#ref(sessionId);
    if (event.type === "available_commands") {
      session.commands = event.commands;
      listener.commands(conversation, event.commands);
    }
    if (event.type === "usage_update" && event.size) listener.contextWindow(conversation, event.size);
    if (turn && !turn.settled) turn.pushUpdate(event);
    else if (!["user_chunk", "usage_update", "available_commands"].includes(event.type))
      listener.betweenTurns(conversation, event);
  }
}
