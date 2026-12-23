import { parseAccountSessionKey } from "../accounts/account.ts";
import type { AcpAvailableCommand, ConversationRef } from "../acp/types.ts";
import type { AcpProfile } from "../agy/types.ts";
import { PROVIDER_ID } from "../identity.ts";
import {
  asNonEmptyString,
  asNonNegInt,
  asRecord,
  asString,
  finiteNumber,
  namedRecords,
  plainObject,
} from "../values.ts";

/** How much of Pi's transcript a conversation has: the number of messages, and the last of them to tell that it still is. */
export interface SyncMark {
  readonly count: number;
  readonly boundary?: string;
}

export interface BilledTokens {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

/** What sessions.json remembers of the AGY conversations of a Pi session and one account. */
export interface SessionBinding {
  /** Its key in the file: the Pi session, and the account (`accountSessionKey`). */
  readonly piSessionId: string;
  /** Missing in what early releases wrote, which had one account. */
  readonly accountId?: string;
  readonly strictSessionId?: string;
  readonly orchSessionId?: string;
  readonly activeProfile: AcpProfile;
  readonly lastSyncedCount: number;
  readonly lastSyncedBoundary?: string;
  /** A session that switches between the profiles sends each only what it missed. */
  readonly syncedByProfile?: Partial<Record<AcpProfile, SyncMark>>;
  /** Set by a fork: the Pi message the forked conversation ends with, until the first turn finds it in the transcript. */
  readonly forkBoundary?: string;
  /** A forked conversation that has run no turn yet: its steps are copies, which the original has billed. */
  readonly unusedFork?: string;
  /** The hash of the agent.md of `strictSessionId`; up to 0.0.21, of the whole tool catalog. */
  readonly strictPromptHash?: string;
  /** The last of Pi's system messages in the prompt that leads `strictSessionId`; later ones went with its messages. */
  readonly strictPromptThrough?: string;
  /** For each conversation, the last step in AGY's database that is billed or reported. */
  readonly lastTelemetryStepIdx: Readonly<Record<string, number>>;
  /** What was billed from AGY's own count because the steps were late; they are recognized when they come. */
  readonly fallbackBilled?: Readonly<Record<string, BilledTokens>>;
  /** The Swarm that runs, and the last one, for its board and its artifacts. */
  readonly activeSwarmConvId?: string;
  readonly lastSwarmConvId?: string;
  readonly availableCommands?: readonly AcpAvailableCommand[];
  readonly lastContextWindow?: number;
  readonly updatedAt: number;
}

/** The fields that are merged entry by entry. */
const MAPS = ["syncedByProfile", "lastTelemetryStepIdx", "fallbackBilled"] as const;

/** A change of a binding; `undefined` removes a field, or an entry of `fallbackBilled`. */
export type BindingPatch = {
  readonly [K in Exclude<keyof SessionBinding, "piSessionId" | "fallbackBilled">]?: SessionBinding[K] | undefined;
} & { readonly fallbackBilled?: Readonly<Record<string, BilledTokens | undefined>> };

type Reader<T> = (raw: unknown) => T | undefined;

const recordOf =
  <T>(read: Reader<T>): Reader<Record<string, T>> =>
  (raw) => {
    const entries = Object.entries(asRecord(raw)).flatMap(([key, value]) => {
      const item = read(value);
      return item === undefined ? [] : [[key, item] as const];
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  };

function billedTokens(raw: unknown): BilledTokens | undefined {
  const names = ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const;
  const counts = names.map((name) => [name, asNonNegInt(plainObject(raw)?.[name])] as const);
  return counts.every(([, count]) => count !== undefined)
    ? (Object.fromEntries(counts) as unknown as BilledTokens)
    : undefined;
}

function syncMark(raw: unknown): SyncMark | undefined {
  const { count, boundary } = asRecord(raw);
  const [messages, last] = [asNonNegInt(count), asNonEmptyString(boundary)];
  return messages === undefined ? undefined : { count: messages, ...(last ? { boundary: last } : {}) };
}

function commands(raw: unknown): AcpAvailableCommand[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return namedRecords(raw).map(({ name, description, input }) => {
    const [about, hint] = [asString(description), asString(plainObject(input)?.hint)];
    return {
      name,
      ...(about === undefined ? {} : { description: about }),
      ...(hint === undefined ? {} : { input: { hint } }),
    };
  });
}

const positive: Reader<number> = (raw) => asNonNegInt(raw) || undefined;
/** Minus one is before the first step. */
const stepIndex: Reader<number> = (raw) => (raw === -1 ? -1 : asNonNegInt(raw));

/** How each field is read from the file; what does not fit is left out. */
const FIELDS: { readonly [K in keyof SessionBinding]?: Reader<SessionBinding[K]> } = {
  piSessionId: asNonEmptyString,
  accountId: asNonEmptyString,
  strictSessionId: asNonEmptyString,
  orchSessionId: asNonEmptyString,
  activeProfile: (raw) => (raw === "orchestration" ? raw : undefined),
  lastSyncedCount: asNonNegInt,
  lastSyncedBoundary: asNonEmptyString,
  syncedByProfile: recordOf(syncMark),
  forkBoundary: asNonEmptyString,
  unusedFork: asNonEmptyString,
  strictPromptHash: asNonEmptyString,
  strictPromptThrough: asNonEmptyString,
  lastTelemetryStepIdx: recordOf(stepIndex),
  fallbackBilled: recordOf(billedTokens),
  activeSwarmConvId: asNonEmptyString,
  lastSwarmConvId: asNonEmptyString,
  availableCommands: commands,
  lastContextWindow: positive,
  updatedAt: finiteNumber,
};

export function newBinding(piSessionId: string): SessionBinding {
  const { accountId } = parseAccountSessionKey(piSessionId);
  return {
    piSessionId,
    ...(accountId === PROVIDER_ID ? {} : { accountId }),
    activeProfile: "strict",
    lastSyncedCount: 0,
    lastTelemetryStepIdx: {},
    updatedAt: Date.now(),
  };
}

export function readBinding(key: string, raw: unknown): SessionBinding | undefined {
  const record = plainObject(raw);
  if (!record) return undefined;
  const fields = Object.entries(FIELDS).flatMap(([name, read]) => {
    const value = read(record[name]);
    return value === undefined ? [] : [[name, value] as const];
  });
  const stored: Partial<SessionBinding> = Object.fromEntries(fields);
  // Early releases kept only the Swarm that runs.
  const lastSwarmConvId = stored.lastSwarmConvId ?? stored.activeSwarmConvId;
  return { ...newBinding(stored.piSessionId ?? key), ...stored, ...(lastSwarmConvId ? { lastSwarmConvId } : {}) };
}

/** Two changes as one, or a binding with a change. */
export function mergePatch<T extends BindingPatch>(first: T, next: BindingPatch): T {
  const maps = MAPS.filter((name) => first[name] ?? next[name]).map((name) => [
    name,
    { ...first[name], ...next[name] },
  ]);
  return { ...first, ...next, ...Object.fromEntries(maps) };
}

export function patchBinding(binding: SessionBinding, patch: BindingPatch): SessionBinding {
  const { fallbackBilled, ...next } = mergePatch(binding, patch);
  const billed = Object.entries(fallbackBilled ?? {}).filter(([, tokens]) => tokens);
  return structuredClone({
    ...next,
    ...(billed.length ? { fallbackBilled: Object.fromEntries(billed) } : {}),
    updatedAt: patch.updatedAt ?? Date.now(),
  });
}

/** Its conversations no longer have Pi's history, so the next turn hands it over again. */
export const NOTHING_SYNCED: BindingPatch = {
  strictSessionId: undefined,
  strictPromptHash: undefined,
  strictPromptThrough: undefined,
  lastSyncedCount: 0,
  lastSyncedBoundary: undefined,
  forkBoundary: undefined,
  syncedByProfile: { strict: { count: 0 }, orchestration: { count: 0 } },
};

export const swarmStarted = (coordinatorId: string): BindingPatch => ({
  activeSwarmConvId: coordinatorId,
  lastSwarmConvId: coordinatorId,
});

/** A Swarm that ended is still the last one, whose board and artifacts can be opened. */
export const swarmEnded = ({ activeSwarmConvId, lastSwarmConvId }: SessionBinding): BindingPatch => ({
  activeSwarmConvId: undefined,
  lastSwarmConvId: activeSwarmConvId ?? lastSwarmConvId,
});

export function conversationOf(binding: SessionBinding, profile: AcpProfile): string | undefined {
  return profile === "strict" ? binding.strictSessionId : binding.orchSessionId;
}

export const bindConversation = (profile: AcpProfile, id: string): BindingPatch =>
  profile === "strict"
    ? { activeProfile: profile, strictSessionId: id }
    : { activeProfile: profile, orchSessionId: id };

/** The conversation of a binding on a profile, as the processes know it. */
export function conversationRef(binding: SessionBinding, profile: AcpProfile): ConversationRef | undefined {
  const id = conversationOf(binding, profile);
  return id ? { id, profile, accountId: binding.accountId ?? PROVIDER_ID } : undefined;
}

/** The conversation the session is on; the other profile's when that one has none yet. */
export function currentConversation(binding: SessionBinding | undefined): ConversationRef | undefined {
  if (!binding) return undefined;
  const { activeProfile } = binding;
  const other = activeProfile === "strict" ? "orchestration" : "strict";
  return conversationRef(binding, activeProfile) ?? conversationRef(binding, other);
}
