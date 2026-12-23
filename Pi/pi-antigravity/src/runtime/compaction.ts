import type {
  ExtensionContext,
  SessionBeforeCompactEvent,
  SessionBeforeCompactResult,
} from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import { PATH_ARGUMENTS } from "../acp/tool-details.ts";
import { AGY_ENTRY_TYPE, type AgyEvent, type ToolCallEvent } from "../entries.ts";
import type { PiHost } from "../host.ts";
import { PROVIDER_ID } from "../identity.ts";
import type { AcpPool } from "../pool/pool.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import { NOTHING_SYNCED, type SessionBinding } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { AntigravityProvider } from "../turns/provider.ts";
import { firstField, plainObject } from "../values.ts";
import type { Conversations } from "./conversations.ts";

type FileOperations = SessionBeforeCompactEvent["preparation"]["fileOps"];

export interface CompactionOptions {
  readonly host: PiHost;
  readonly accounts: Pick<Accounts, "has">;
  readonly store: Pick<SessionStore, "patch" | "delete">;
  readonly conversations: Pick<Conversations, "of" | "close">;
  readonly pool: Pick<AcpPool, "orchestrationBusy">;
  readonly turns: Pick<AntigravityProvider, "callOff">;
}

type WriteHeld = (ctx: ExtensionContext) => readonly AgyEvent[];

function noteFiles({ name = "", args, diff, allDiffs = [], artifactMeta }: ToolCallEvent, files: FileOperations): void {
  for (const { path } of allDiffs) files.edited.add(path);
  const path = diff?.path ?? artifactMeta?.path ?? firstField(args, PATH_ARGUMENTS);
  if (allDiffs.length || !path) return;
  const did = name.toLowerCase();
  if (diff || /edit|replace/.test(did)) files.edited.add(path);
  else if (/write|create/.test(did)) files.written.add(path);
  else if (/read|view/.test(did)) files.read.add(path);
}

/** Pi summarizes a session: AGY's conversations have the old history then, and new ones begin with the summary. */
export class Compactions {
  readonly #options: CompactionOptions;
  readonly #writeHeld: WriteHeld;
  /** Why the compaction that Pi reports as cancelled was called off. */
  #calledOff: string | undefined;

  constructor(options: CompactionOptions, writeHeld: WriteHeld) {
    this.#options = options;
    this.#writeHeld = writeHeld;
  }

  async before(
    event: SessionBeforeCompactEvent,
    ctx: ExtensionContext,
  ): Promise<SessionBeforeCompactResult | undefined> {
    this.#calledOff = this.#notNeeded(event, ctx);
    if (this.#calledOff) return { cancel: true };
    const { fileOps } = event.preparation;
    const stored = event.branchEntries.flatMap((entry) =>
      entry.type === "custom" && entry.customType === AGY_ENTRY_TYPE
        ? [plainObject(entry.data) as AgyEvent | undefined]
        : [],
    );
    // Pi read the branch before this event, so a compaction within a run lacks what is written only now.
    for (const item of [...stored, ...this.#writeHeld(ctx)]) if (item?.kind === "tool_call") noteFiles(item, fileOps);
    await this.#options.turns.callOff(piSessionIdOf(ctx), "Preempted by Pi context compaction");
    return undefined;
  }

  /** Pi says no more than that the compaction was cancelled; the reason takes the place of that line. */
  failed(): void {
    if (this.#calledOff) this.#options.host.session.notify(this.#calledOff);
    this.#calledOff = undefined;
  }

  async done(ctx: ExtensionContext): Promise<void> {
    const { conversations, store } = this.#options;
    for (const binding of conversations.of(piSessionIdOf(ctx))) {
      const keepsCoordinator = this.#awaitsSwarm(binding);
      await conversations.close(binding, { keepsCoordinator });
      // The report of a Swarm finds this session through the binding.
      if (keepsCoordinator) store.patch(binding.piSessionId, NOTHING_SYNCED);
      else store.delete(binding.piSessionId);
    }
  }

  /** A finished orchestration reply has the input of all its steps, which Pi takes for an overflow of the context. */
  #notNeeded(event: SessionBeforeCompactEvent, ctx: ExtensionContext): string | undefined {
    if (event.reason !== "overflow" || event.willRetry) return undefined;
    const message = event.branchEntries
      .flatMap((entry) => (entry.type === "message" && entry.message.role === "assistant" ? [entry.message] : []))
      .at(-1);
    const contextWindow = ctx.getContextUsage()?.contextWindow ?? 0;
    const { tokensBefore, settings } = event.preparation;
    if (!message || !this.#options.accounts.has(message.provider)) return undefined;
    if (tokensBefore > contextWindow - settings.reserveTokens) return undefined;
    const [read, held, size] = [message.usage.input + message.usage.cacheRead, tokensBefore, contextWindow].map(
      (count) => count.toLocaleString("en-US"),
    );
    return `Not compacted: the last AGY turn read ${read} tokens over many steps, but the context holds only ${held} of ${size}.`;
  }

  /** Whether a Swarm's report is still to come: workers are at work, or they are done and the coordinator writes it. */
  #awaitsSwarm({
    orchSessionId,
    activeSwarmConvId,
    lastSwarmConvId,
    accountId = PROVIDER_ID,
  }: SessionBinding): boolean {
    if (!orchSessionId) return false;
    if (activeSwarmConvId) return true;
    return lastSwarmConvId === orchSessionId && this.#options.pool.orchestrationBusy(accountId);
  }
}
