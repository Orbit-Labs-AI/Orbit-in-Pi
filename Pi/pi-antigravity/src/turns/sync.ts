import type { AcpProfile } from "../agy/types.ts";
import type { McpToolDefinition } from "../bridge/types.ts";
import { agentHash, carrierHash } from "../carrier/agent.ts";
import { askEnd, boundaryFingerprint, type Transcript } from "../history/messages.ts";
import type { BindingPatch, SessionBinding, SyncMark } from "../sessions/binding.ts";
import type { TurnSession } from "./session.ts";

const NOTHING: SyncMark = { count: 0 };

/** The mark of a profile; early releases kept one, for the profile the session was on. */
function markOf(
  { syncedByProfile, activeProfile, lastSyncedCount, lastSyncedBoundary }: SessionBinding,
  profile: AcpProfile,
): SyncMark {
  if (syncedByProfile) return syncedByProfile[profile] ?? NOTHING;
  if (activeProfile !== profile) return NOTHING;
  return { count: lastSyncedCount, ...(lastSyncedBoundary ? { boundary: lastSyncedBoundary } : {}) };
}

/** What AGY's conversations hold of Pi's transcript. A mark counts only while its last message is still where it was. */
export class Synced {
  readonly #messages: Transcript;
  readonly #binding: SessionBinding | undefined;

  constructor(messages: Transcript, binding: SessionBinding | undefined) {
    this.#messages = messages;
    this.#binding = binding;
  }

  get count(): number {
    const { lastSyncedCount: count = 0, lastSyncedBoundary: boundary } = this.#binding ?? {};
    return this.#holds({ count, ...(boundary ? { boundary } : {}) }) ? count : 0;
  }

  /** Whether AGY has everything Pi wants answered, as when Pi repeats a request whose answer failed. */
  get hasAll(): boolean {
    const { count } = this;
    return count > 0 && count >= askEnd(this.#messages) && this.#binding?.lastSyncedBoundary !== undefined;
  }

  /** What the conversation of a profile has: the leading messages, and whether it took part at all. */
  of(profile: AcpProfile): { count: number; tookPart: boolean } {
    const mark = this.#binding ? markOf(this.#binding, profile) : NOTHING;
    return { count: this.#holds(mark) ? mark.count : 0, tookPart: mark.count > 0 };
  }

  #holds({ count, boundary }: SyncMark): boolean {
    return !boundary || boundary === boundaryFingerprint(this.#messages[count - 1]);
  }
}

/** The conversation of a profile has the first `count` messages, of which `last` is the last. */
export function syncedThrough(profile: AcpProfile, count: number, last: string | undefined): BindingPatch {
  return {
    lastSyncedCount: count,
    lastSyncedBoundary: last,
    syncedByProfile: { [profile]: { count, ...(last ? { boundary: last } : {}) } },
  };
}

/** The binding of a session; after a fork, the message it was made at becomes the mark it stands for. */
export function currentBinding(session: TurnSession, messages: Transcript): SessionBinding | undefined {
  const { binding } = session;
  if (!binding?.forkBoundary) return binding;
  const { forkBoundary, activeProfile } = binding;
  const count = messages.findLastIndex((message) => boundaryFingerprint(message) === forkBoundary) + 1;
  return session.patch({
    ...syncedThrough(activeProfile, count, count ? forkBoundary : undefined),
    forkBoundary: undefined,
  });
}

/** AGY keeps the agent.md a conversation was made with. Bindings up to 0.0.21 have the hash of the whole catalog. */
export function agentChanged(binding: SessionBinding | undefined, tools: readonly McpToolDefinition[]): boolean {
  const bound = binding?.strictSessionId ? binding.strictPromptHash : undefined;
  return bound !== undefined && bound !== agentHash(tools) && bound !== carrierHash(tools);
}
