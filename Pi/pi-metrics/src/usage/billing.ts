import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ModelRegistry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { declaredParts, declaredUsage, type MarkedMessage } from "../contract/usage-marker.ts";
import { isRecord } from "../kit/json.ts";
import type { UsagePart } from "../kit/metrics/contract.ts";
import { amount } from "../numbers.ts";

export interface Billing {
  readonly provider?: string;
  readonly model?: string;
  /** The model that answered, when a router chose another than the requested one. */
  readonly responseModel?: string;
  readonly api?: string;
  /** The models that made the reply together; each part is priced with its own. */
  readonly parts?: readonly UsagePart[];
}

export type Registry = Pick<ModelRegistry, "getAll" | "getModelsOfType" | "find" | "getProvider" | "isUsingOAuth">;

export const normalized = (name: string | undefined): string => name?.trim().toLowerCase() ?? "";

/** Antigravity in every form it was connected to Pi: its provider ids, account numbers and bridges. */
export function isAntigravity(provider: string | undefined, api?: string): boolean {
  return (
    /^(?:antigravity|(?:orbit-)?agy)(?:-|$)/.test(normalized(provider)) ||
    /^(?:antigravity|(?:orbit-)?agy)-/.test(normalized(api))
  );
}

/** Google AI Ultra, and Pi Models' further accounts of it, also where a record carries no api. */
export function isGoogleSubscription(provider: string | undefined, api?: string): boolean {
  return /^google-(?:ai-ultra(?:-|$)|sub-\d+$)/.test(normalized(provider)) || normalized(api) === "google-interactions";
}

export function isSubscription({ provider = "", api }: Billing, registry?: Registry): boolean {
  const name = normalized(provider);
  if (!name) return false;
  // Kimi Code and its membership keys (kimi-api-2) are plan usage too.
  if (/^(?:openai-codex|kimi-coding|kimi-api-\d+)$|-sub-\d+$/.test(name) || isGoogleSubscription(provider, api))
    return true;
  // SAFETY: Pi asks for nothing but the provider.
  const signedIn = registry?.isUsingOAuth({ provider } as Parameters<Registry["isUsingOAuth"]>[0]);
  return signedIn === true && isPlanProvider(provider, registry);
}

/** How a model is paid for: by a plan, or by credits for each use; null where that is as usual. */
export type BillingKind = "plan" | "payg" | null;

type AnsweringModel = { readonly provider: string; readonly id: string; readonly api: string } | undefined;

/**
 * What Pi's Radius gateway billed the latest answer to, by the rules of Pi's own footer: an answer that names no such
 * credits ends it, an HTTP error does not, and it holds for the model that answered alone.
 */
export class CreditPool {
  #last: { readonly provider: string; readonly id: string; readonly kind: "plan" | "payg" } | undefined;

  /** True when that has changed. */
  observe(status: number, headers: Readonly<Record<string, string>>, model: AnsweringModel): boolean {
    if (status < 200 || status >= 300) return false;
    const before = this.#last;
    const kind = model?.api === "pi-messages" ? headers["x-radius-credit-pool"] : undefined;
    this.#last =
      model && (kind === "plan" || kind === "payg") ? { provider: model.provider, id: model.id, kind } : undefined;
    return (
      before?.provider !== this.#last?.provider || before?.kind !== this.#last?.kind || before?.id !== this.#last?.id
    );
  }

  kindOf(model: AnsweringModel, registry?: Registry): BillingKind {
    if (!model) return null;
    const last = this.#last;
    if (model.api === "pi-messages" && last?.provider === model.provider && last.id === model.id) return last.kind;
    return isSubscription(model, registry) ? "plan" : null;
  }
}

/**
 * Whether a price for this provider is an API equivalent and no charge. Claude's subscriptions are none: outside Claude's
 * own programs they draw on paid extra usage.
 */
export function isPlanPrice(billing: Billing, registry?: Registry): boolean {
  if (isAntigravity(billing.provider, billing.api)) return true;
  if (/^anthropic(?:-(?:sub|api)-\d+)?$/i.test(billing.provider ?? "")) return false;
  return isSubscription(billing, registry);
}

export function isPlanProvider(provider: string, registry: Registry | undefined): boolean {
  return registry?.getProvider(provider.trim())?.auth?.oauth?.isSubscription === true;
}

function replyBilling(
  message: Pick<AssistantMessage, "provider" | "model" | "responseModel" | "api"> & MarkedMessage,
): Billing {
  const { provider, model, responseModel, api } = message;
  const parts = declaredParts(message);
  return { provider, model, responseModel, api, ...(parts ? { parts } : {}) };
}

/** The model a tool result or a summary names for its usage; never the session's, which did not produce it. */
export function namedBilling(details: unknown): Billing | undefined {
  if (!isRecord(details)) return undefined;
  const { provider, model } = details;
  return typeof provider === "string" && typeof model === "string" && provider && model
    ? { provider, model }
    : undefined;
}

interface Reply extends MarkedMessage {
  readonly provider?: string;
  readonly api?: string;
  readonly stopReason?: string;
  readonly usage?: Usage;
}

/**
 * Whether a reply's usage is a placeholder nobody is billed for: declared as one, or, in sessions from before that
 * marker, an Antigravity tool turn without cost or cache whose total is more than its parts.
 */
export function isPlaceholder(message: Reply): boolean {
  const declared = declaredUsage(message);
  if (declared) return declared === "synthetic";
  const { usage } = message;
  if (!usage || message.stopReason !== "toolUse" || !isAntigravity(message.provider, message.api)) return false;
  const input = amount(usage.input);
  const billed = amount(usage.cost?.total) + amount(usage.cacheRead) + amount(usage.cacheWrite);
  return billed === 0 && input > 0 && amount(usage.totalTokens) > input + amount(usage.output);
}

type ModelRef = Pick<Billing, "provider" | "model">;

interface BilledUsage {
  readonly usage: Usage;
  readonly billing: Billing | undefined;
}

function modelOf(entry: SessionEntry): ModelRef | undefined {
  if (entry.type === "model_change") return { provider: entry.provider, model: entry.modelId };
  if (entry.type !== "message" || entry.message.role !== "assistant") return undefined;
  return { provider: entry.message.provider, model: entry.message.model };
}

function usageOf(entry: SessionEntry, selected: ModelRef): { usage: Usage | undefined; billing?: Billing } | undefined {
  switch (entry.type) {
    case "usage":
      return { usage: entry.usage, billing: { provider: entry.provider, model: entry.model } };
    case "compaction":
    case "branch_summary":
      // Pi summarizes with the selected model; an extension's summary names its own, or none.
      return { usage: entry.usage, billing: entry.fromHook ? namedBilling(entry.details) : selected };
    case "message":
      break;
    default:
      return undefined;
  }
  const { message } = entry;
  if (message.role === "assistant")
    return isPlaceholder(message) ? undefined : { usage: message.usage, billing: replyBilling(message) };
  return message.role === "toolResult" ? { usage: message.usage, billing: namedBilling(message.details) } : undefined;
}

/**
 * Whom the usage of each session entry is billed to. An entry inherits the model of its parent, so that the summary of
 * one branch is never priced with the model of another.
 */
export class BillingTrail {
  readonly #models = new Map<string, ModelRef>();
  #latest: ModelRef = {};

  /** The usage an entry adds; undefined when it adds none. Call it for every entry, in the order of the session. */
  follow(entry: SessionEntry): BilledUsage | undefined {
    const inherited = (entry.parentId && this.#models.get(entry.parentId)) || this.#latest;
    const chosen = modelOf(entry);
    if (chosen) this.#latest = chosen;
    this.#models.set(entry.id, chosen ?? inherited);
    const { usage, billing } = usageOf(entry, inherited) ?? {};
    return usage && { usage, billing };
  }

  /** An entry Pi Metrics appended itself carries the latest model on. */
  adopt(entryId: string): void {
    this.#models.set(entryId, this.#latest);
  }
}
