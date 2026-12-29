import type {
  ExtensionContext,
  SessionBeforeCompactEvent,
  SessionBeforeCompactResult,
} from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import { PATH_ARGUMENTS } from "../acp/tool-details.ts";
import { AGY_ENTRY_TYPE, type AgyEvent } from "../entries.ts";
import type { PiHost } from "../host.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import type { AntigravityProvider } from "../turns/provider.ts";
import { firstField, plainObject } from "../values.ts";

type FileOperations = SessionBeforeCompactEvent["preparation"]["fileOps"];

export interface CompactionOptions {
  readonly host: PiHost;
  readonly accounts: Pick<Accounts, "has">;
  readonly turns: Pick<AntigravityProvider, "callOff">;
}

type WriteHeld = (ctx: ExtensionContext) => readonly AgyEvent[];

function noteCall(name: string, path: string | undefined, files: FileOperations): void {
  if (!path) return;
  const did = name.toLowerCase();
  if (/edit|replace/.test(did)) files.edited.add(path);
  else if (/write|create/.test(did)) files.written.add(path);
  else if (/read|view/.test(did)) files.read.add(path);
}

function noteFiles(event: AgyEvent, files: FileOperations): void {
  if (event.kind === "tool_calls" || event.kind === "agent_message")
    for (const { name, path } of event.calls ?? []) noteCall(name, path, files);
  if (event.kind !== "tool_call") return;
  const { name = "", args, diff, allDiffs = diff ? [diff] : [], artifactMeta } = event;
  for (const { path } of allDiffs) files.edited.add(path);
  if (!allDiffs.length) noteCall(name, artifactMeta?.path ?? firstField(args, PATH_ARGUMENTS), files);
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
    for (const item of [...stored, ...this.#writeHeld(ctx)]) if (item) noteFiles(item, fileOps);
    await this.#options.turns.callOff(piSessionIdOf(ctx), "Preempted by Pi context compaction");
    return undefined;
  }

  /** Pi says no more than that the compaction was cancelled; the reason takes the place of that line. */
  failed(): void {
    if (this.#calledOff) this.#options.host.session.notify(this.#calledOff);
    this.#calledOff = undefined;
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
}
