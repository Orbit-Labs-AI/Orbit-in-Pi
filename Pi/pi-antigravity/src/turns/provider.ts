import type {
  Api,
  AssistantMessageEventStream,
  ImageContent,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import type { SteerDeliveryResult, TurnHandle } from "../acp/turn-types.ts";
import { offerText, parsePromptCommand } from "../agy/commands.ts";
import { fitsUpdate } from "../bridge/results.ts";
import type { BridgeTools } from "../bridge/types.ts";
import { fitMessage } from "../history/limits.ts";
import { extractToolResults, steeredInputs, withLostSteers, type Transcript } from "../history/messages.ts";
import { promptBlocks } from "../history/prompt-blocks.ts";
import { promptChanges } from "../history/system-prompt.ts";
import { errorMessage } from "../kit/text.ts";
import type { ModelCatalog } from "../models/catalog.ts";
import { CommandNotOfferedError } from "../pool/errors.ts";
import type { AsideRequest, BoundSession, TurnRequest } from "../pool/types.ts";
import type { ActiveSession } from "../sessions/active.ts";
import { bindConversation, currentConversation, swarmStarted } from "../sessions/binding.ts";
import { oneOffKey, sessionIdOr } from "../sessions/ids.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { SettingsReader } from "../settings.ts";
import type { TelemetryReaders } from "../telemetry/readers.ts";
import type { StepTelemetry } from "../telemetry/types.ts";
import { sliceUtf8Prefix } from "../text/utf8.ts";
import { plainObject } from "../values.ts";
import { UsageLedger, type LedgerWaits } from "./ledger.ts";
import { TurnPlanner, type TurnPlan } from "./planner.ts";
import { TurnRelay, type RelayServices } from "./relay.ts";
import { Reply } from "./reply.ts";
import { PiRequest } from "./request.ts";
import { RunningTurn } from "./running-turn.ts";
import { TurnSession } from "./session.ts";
import { currentBinding, Synced } from "./sync.ts";
import type { TurnBridge, TurnListener, TurnPool, TurnUsage } from "./types.ts";

interface ProviderOptions {
  readonly settings: SettingsReader;
  readonly catalog: Pick<ModelCatalog, "find">;
  readonly store: Pick<SessionStore, "get" | "patch">;
  readonly pool: TurnPool;
  readonly bridge: TurnBridge;
  readonly telemetry: Pick<TelemetryReaders, "for">;
  readonly usage: TurnUsage;
  readonly listener: TurnListener;
  readonly active: Pick<ActiveSession, "context">;
  readonly modelOnlyTools: () => ReadonlySet<string>;
  readonly waits?: LedgerWaits;
  readonly silenceMs?: RelayServices["silenceMs"];
}

/** So much of a steer tells it apart; AGY gets a very long one shortened behind its beginning. */
const STEER_BYTES = 1_000;

/** What the work gives, or undefined as soon as the signal aborts; the work itself goes on. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (!signal) return work;
  const over = new AbortController();
  const aborted = new Promise<undefined>((resolve) => {
    if (signal.aborted) resolve(undefined);
    signal.addEventListener("abort", () => resolve(undefined), { once: true, signal: over.signal });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    over.abort();
  }
}

/** Pi's provider: answers a request with a turn of AGY, or with what comes next in the turn that waits for Pi's tools. */
export class AntigravityProvider {
  readonly #options: ProviderOptions;
  readonly #planner: TurnPlanner;
  readonly #ledger: UsageLedger;
  readonly #relay: RelayServices;
  readonly #running = new WeakMap<
    TurnHandle,
    {
      turn: RunningTurn;
      model: string;
      effort: TurnRequest["effort"];
      applied: string | undefined;
    }
  >();
  readonly #oneOffs = new Map<string, TurnSession>();
  #oneOffCount = 0;

  constructor(options: ProviderOptions) {
    const { bridge, usage, listener, silenceMs, waits, telemetry, catalog } = options;
    this.#options = options;
    this.#planner = new TurnPlanner(options);
    this.#ledger = new UsageLedger({ telemetry, catalog, usage, ...(waits ? { waits } : {}) });
    this.#relay = { bridge, ledger: this.#ledger, usage, listener, ...(silenceMs ? { silenceMs } : {}) };
  }

  /** Writes the reply to a request of Pi's; resolves when it is over, and never rejects. */
  async answer(
    stream: AssistantMessageEventStream,
    model: Model<Api>,
    { messages }: TranscriptContext,
    options: SimpleStreamOptions = {},
  ): Promise<void> {
    const reply = new Reply(stream, model);
    try {
      await this.#answer(reply, messages, options);
    } catch (error) {
      reply.fail("error", errorMessage(error));
    }
  }

  async #answer(reply: Reply, messages: Transcript, options: SimpleStreamOptions): Promise<void> {
    const cwd = this.#options.active.context?.cwd ?? process.cwd();
    const session = this.#session(reply, messages, options, sessionIdOr(options.sessionId, cwd));
    const request = new PiRequest(reply, messages, options, session, cwd);
    if (options.signal?.aborted) {
      void this.callOff(session.id, "Operation aborted");
      reply.abort();
      return;
    }
    const tools = this.#planner.toolsFor(request);
    this.#options.bridge.setSessionTools(session.id, tools);
    const turn = this.#goOn(request) ?? (await this.#begin(request, tools));
    if (turn) await new TurnRelay(this.#relay, request, turn).run();
    else if (session.isOneOff) this.#options.bridge.forgetSession(session.id);
  }

  async steer(piSessionId: string, text: string, images: readonly ImageContent[] = []): Promise<SteerDeliveryResult> {
    const { pool, bridge, settings } = this.#options;
    const turn = pool.activeTurn(piSessionId);
    if (!turn) return { delivered: false, via: "none", reason: "No active AGY turn" };
    // While AGY waits for a tool of Pi's, the steer goes along with its result: another prompt could end the turn under it.
    if (bridge.pendingCallIds(piSessionId).length)
      return { delivered: false, via: "none", reason: "parked-bridge-call" };
    return turn.steer(promptBlocks({ text: fitMessage(text), images }), settings.get("steer.mode"));
  }

  /** Ends a session's turn, if one runs: AGY stops, and its calls of Pi's tools fail. */
  async callOff(piSessionId: string, reason: string): Promise<void> {
    const { pool, bridge } = this.#options;
    // Before its calls fail: otherwise AGY would ask its model once more, about the failure.
    const cancelled = pool.activeTurn(piSessionId)?.cancel();
    bridge.failPendingCalls(reason, piSessionId);
    bridge.bindTurn(piSessionId, undefined);
    await cancelled?.catch(() => undefined);
  }

  /** Steps of a conversation outside any turn, which count as reported from now on. */
  claimSteps(piSessionId: string, conversationId: string, accountId: string): StepTelemetry[] {
    return this.#ledger.claim(new TurnSession(piSessionId, accountId, this.#options.store), conversationId);
  }

  /** Asks a side question in a fork of a conversation. What it uses is reported with the session's other usage. */
  async askAside(
    piSessionId: string,
    request: AsideRequest,
  ): Promise<Pick<TurnHandle, "next" | "outcome"> | undefined> {
    const { id, accountId } = request.conversation;
    const telemetry = this.#options.telemetry.for(accountId);
    // The fork begins with copies of steps that are billed.
    let copied = -1;
    const onForked = (fork: string): void => {
      const last = telemetry.lastStep(fork);
      copied = last < 0 ? telemetry.lastStep(id) : last;
    };
    const handle = await this.#options.pool.askAside({ ...request, onForked });
    if (!handle) return undefined;
    const outcome = handle.outcome.then(async (ended) => {
      await this.#ledger.reportAside(piSessionId, ended, accountId, copied, request.signal);
      return ended;
    });
    return { next: () => handle.next(), outcome };
  }

  /** A request beside the session, such as a summary, gets a session of its own: no shared tools, turn or bill. */
  #session({ model }: Reply, messages: Transcript, options: SimpleStreamOptions, id: string): TurnSession {
    const { store, bridge } = this.#options;
    if (options.cacheRetention !== "none" && options.disableContinuation !== true)
      return new TurnSession(id, model.provider, store);
    const latest = this.#oneOffs.get(id);
    if (latest && extractToolResults(messages, bridge.pendingCallIds(latest.id)).length) return latest;
    const session = new TurnSession(oneOffKey(id, ++this.#oneOffCount), model.provider);
    this.#oneOffs.set(id, session);
    return session;
  }

  /** Only the same account, model and thinking level can go on with a parked tool call. */
  #goOn(request: PiRequest): RunningTurn | undefined {
    const { messages, session, reply } = request;
    const { pool, bridge } = this.#options;
    const handle = pool.activeTurn(session.id);
    const active = handle && this.#running.get(handle);
    if (!active || active.turn.session.accountId !== session.accountId) return undefined;
    const results = extractToolResults(messages, bridge.pendingCallIds(session.id));
    const last = results.at(-1);
    if (!last) return undefined;
    const { model, effort } = this.#planner.modelFor(request);
    const { turn } = active;
    const said = steeredInputs(messages);
    if (said.some(({ text }) => parsePromptCommand(text))) return undefined;
    const steer = {
      changes:
        handle.profile === "strict" ? promptChanges(messages, session.binding?.lastSyncedCount ?? messages.length) : "",
      text: said
        .map(({ text }) => text)
        .filter(Boolean)
        .join("\n\n"),
      images: said.flatMap(({ images }) => images),
    };
    if (model !== active.model || effort !== active.effort || !fitsUpdate(last.content, steer)) {
      request.continuingTools = true;
      return undefined;
    }
    if (active.applied) reply.thinksAt(active.applied);
    turn.hasArrived = this.#ledger.arrival(session, handle.sessionId, { kind: "toolResults", count: results.length });
    for (const result of results)
      bridge.resolveToolResult(result.toolCallId, result, result === last ? steer : undefined);
    return turn;
  }

  async #begin(request: PiRequest, tools: BridgeTools): Promise<RunningTurn | undefined> {
    const { session, reply } = request;
    // One that an abort left behind, or that runs on the account the user has just switched away from.
    await this.callOff(session.id, "Superseded by new turn");
    request.messages = this.#withLostSteers(request);
    const plan = this.#planner.plan(request, tools);
    if (!plan) {
      reply.fail("error", "No user message to send to Antigravity.");
      return undefined;
    }
    if (plan.notice) this.#notice(session, plan.notice);
    try {
      return await this.#start(request, plan);
    } catch (error) {
      if (error instanceof CommandNotOfferedError) {
        this.#notice(session, offerText(error.offered));
        reply.fail("error", error.message);
      } else await request.fail(errorMessage(error), "Antigravity failed to start turn: ");
      return undefined;
    }
  }

  /** A steer counts as told once it is sent. AGY's record says whether it took one before it ended or failed. */
  #withLostSteers({ messages, session }: PiRequest): Transcript {
    const binding = currentBinding(session, messages);
    const conversation = currentConversation(binding);
    if (!conversation) return messages;
    const telemetry = this.#options.telemetry.for(session.accountId);
    return withLostSteers(messages, new Synced(messages, binding).count, (text) => {
      return telemetry.hasPrompt(conversation.id, sliceUtf8Prefix(text, STEER_BYTES)) === false;
    });
  }

  async #start(request: PiRequest, plan: TurnPlan): Promise<RunningTurn | undefined> {
    const { session, reply, signal } = request;
    const { pool, bridge } = this.#options;
    const wanted = await this.#payload(request, plan.request);
    // What an aborted turn left must not count for this one.
    if (wanted.agySessionId) this.#ledger.settle(session, wanted.agySessionId);
    let hasArrived = (): boolean => false;
    const opening = pool.startTurn({
      ...wanted,
      onSessionBound: (bound) => {
        const { sessionId, fresh: isNew } = bound;
        hasArrived = this.#ledger.arrival(session, sessionId, { kind: "prompts", count: 1, isNew });
        this.#bound(request, plan, bound);
      },
    });
    const handle = await untilAborted(opening, signal);
    if (!handle) {
      // Escape ends the reply at once; what AGY still opens for it is called off when it comes.
      void opening.then((late) => late.cancel()).catch(() => undefined);
      reply.abort();
      return undefined;
    }
    const turn = new RunningTurn(handle, session, hasArrived, plan.sessionOnly);
    const { model, effort } = plan.request;
    this.#running.set(handle, { turn, model, effort, applied: reply.message.providerThinkingLevel });
    bridge.bindTurn(session.id, handle);
    if (session.isOneOff) void handle.outcome.then(() => this.#forget(session, handle));
    await request.respond(200);
    return turn;
  }

  /** Extensions of Pi can look at a request, and replace it. */
  async #payload({ options, model }: PiRequest, planned: TurnPlan["request"]): Promise<TurnPlan["request"]> {
    const replaced = await options.onPayload?.(planned, model);
    return plainObject(replaced) ? (replaced as TurnRequest) : planned;
  }

  /** AGY has a conversation for the turn, and gets the prompt next. */
  #bound(request: PiRequest, { request: planned, command, strictPrompt }: TurnPlan, bound: BoundSession): void {
    const { session, reply } = request;
    const { sessionId, profile, fresh, effort } = bound;
    const { listener, usage } = this.#options;
    if (effort) reply.thinksAt(effort);
    if (profile !== planned.profile)
      this.#notice(
        session,
        "Antigravity's codemode-only carrier could not start, so this turn runs with AGY's own prompt and tools (acp.strictFallback is on).",
      );
    else if (planned.agySessionId && fresh)
      this.#notice(
        session,
        "AGY no longer has this session's conversation; the turn starts a new one with Pi's history.",
      );
    const isSwarm = command === "/swarm";
    session.patch({
      ...bindConversation(profile, sessionId),
      ...(profile === "strict" ? strictPrompt : {}),
      ...(isSwarm ? swarmStarted(sessionId) : {}),
    });
    if (isSwarm) listener.swarm(session.id, { id: sessionId, profile, accountId: session.accountId });
    usage.turnBound(session.id, sessionId, command, session.accountId);
  }

  /** A request beside the session is over: nothing goes on from its conversation. */
  #forget(session: TurnSession, { profile, sessionId }: TurnHandle): void {
    this.#options.bridge.forgetSession(session.id);
    void this.#options.pool.closeSession({ id: sessionId, profile, accountId: session.accountId });
  }

  #notice({ id }: TurnSession, text: string): void {
    this.#options.listener.show(id, { kind: "notice", timestamp: Date.now(), text });
  }
}
