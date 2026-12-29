import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Account } from "../accounts/account.ts";
import { notify, UsageError, type Level } from "../kit/command/hub.ts";
import type { PaneConversation } from "../panes/panes.ts";
import type { Runtime } from "../runtime/runtime.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import { currentConversation, type SessionBinding } from "../sessions/binding.ts";
import type { TelemetryReader } from "../telemetry/reader.ts";

export const NO_CONVERSATION = "There is no AGY conversation in this Pi session yet; send a message first.";
/** The status in Pi's footer while a command waits for AGY. */
export const WAITING = "antigravity-waiting";
const NO_ACCOUNT =
  "No Antigravity account is configured. Run /login → Sign in with an account → Antigravity (AGY) · add account.";

/** A subcommand as it runs: what the user typed, and the account and the conversation they mean without saying so. */
export class CommandCall {
  readonly runtime: Runtime;
  readonly ctx: ExtensionCommandContext;
  readonly text: string;
  readonly words: readonly string[];

  constructor(runtime: Runtime, ctx: ExtensionCommandContext, input: { text: string; words: readonly string[] }) {
    this.runtime = runtime;
    this.ctx = ctx;
    this.text = input.text;
    this.words = input.words;
  }

  get piSessionId(): string {
    return piSessionIdOf(this.ctx);
  }

  get account(): Account {
    const account = this.runtime.accounts.active(this.ctx.model?.provider);
    if (!account) throw new UsageError(NO_ACCOUNT);
    return account;
  }

  get binding(): SessionBinding | undefined {
    const { accounts, conversations } = this.runtime;
    return conversations.current(this.piSessionId, accounts.active(this.ctx.model?.provider)?.id);
  }

  get conversation(): PaneConversation | undefined {
    const { binding, piSessionId } = this;
    const id = this.text || currentConversation(binding)?.id || this.runtime.pool.activeTurn(piSessionId)?.sessionId;
    return id ? { id, accountId: binding?.accountId ?? this.ctx.model?.provider } : undefined;
  }

  /** The Swarm the user names, else the one that runs, or ran last. */
  swarm(named = ""): PaneConversation | undefined {
    const { binding } = this;
    const id = named || binding?.activeSwarmConvId || binding?.lastSwarmConvId || binding?.orchSessionId;
    return id ? { id, accountId: binding?.accountId ?? this.ctx.model?.provider } : undefined;
  }

  telemetry(conversation: PaneConversation): TelemetryReader {
    return this.runtime.telemetry.for(conversation.accountId);
  }

  say(message: string | undefined, level?: Level): void {
    if (message) notify(this.ctx, message, level);
  }

  /** Says in the footer what the user waits for. */
  async waitFor<T>(what: string, work: Promise<T>): Promise<T> {
    const { session } = this.runtime.host;
    session.status(WAITING, what);
    try {
      return await work;
    } finally {
      session.status(WAITING, undefined);
    }
  }
}

export function needConversation(conversation: PaneConversation | undefined): PaneConversation {
  if (!conversation) throw new UsageError(NO_CONVERSATION);
  return conversation;
}
