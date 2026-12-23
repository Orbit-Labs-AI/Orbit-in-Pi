import {
  calculateCost,
  type ClassifierApi,
  type ClassifierContext,
  type ClassifierModel,
  type ClassifierOptions,
  type ClassifierResult,
  type Usage,
} from "@earendil-works/pi-ai";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import { errorMessage, plainLine } from "../kit/text.ts";
import type { KeyPool, KeySlot } from "./key-pool.ts";
import { Questionnaire } from "./questionnaire.ts";

type DecisionModel = ClassifierModel<ClassifierApi>;

const MINUTE = 60_000;
const REST = { limited: MINUTE, rejected: 5 * MINUTE, unreachable: 15_000 } as const;
const LONGEST_RETRY_AFTER = 10 * MINUTE;

const NO_KEY =
  'No Gemini API key for Google Decisions: sign in to Google with an API key through /login (each further key goes to its "API key N" entry), or set GEMINI_API_KEY.';

/** A failure that another key may not have; this one rests. */
class KeyFailure extends Error {
  readonly restMs: number;

  constructor(message: string, restMs: number) {
    super(message);
    this.restMs = restMs;
  }
}

function parsed(text: string): JsonRecord | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Google answers an invalid or expired key with 400 INVALID_ARGUMENT, not with 401. */
function rejectsKey(body: string): boolean {
  const error = parsed(body)?.error;
  const details = isRecord(error) && Array.isArray(error.details) ? error.details : [];
  const reasons = details.map((detail: unknown) => (isRecord(detail) ? detail.reason : undefined));
  return (
    reasons.some((reason) => reason === "API_KEY_INVALID" || reason === "API_KEY_EXPIRED") ||
    /API key (?:not valid|expired)/i.test(body)
  );
}

function retryAfter(headers: Headers): number {
  const value = headers.get("retry-after")?.trim() ?? "";
  const ms = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.min(ms, LONGEST_RETRY_AFTER) : 0;
}

/** Undefined for an error every key would get, such as a request the safety filter blocked. */
function restAfter({ status, headers }: Response, body: string): number | undefined {
  if (status === 429) return Math.max(REST.limited, retryAfter(headers));
  if (status === 401 || status === 403 || (status === 400 && rejectsKey(body))) return REST.rejected;
  return status >= 500 ? REST.unreachable : undefined;
}

function describe(status: number, body: string): string {
  const error = parsed(body)?.error;
  if (isRecord(error) && typeof error.message === "string" && error.message) {
    const code = error.status ?? error.code;
    return `HTTP ${status}${typeof code === "string" || typeof code === "number" ? ` (${code})` : ""}: ${error.message}`;
  }
  const snippet = body.trim();
  return snippet ? `HTTP ${status}: ${snippet}` : `HTTP ${status}`;
}

function headersFor(key: string, extra: ClassifierOptions["headers"]): Headers {
  const headers = new Headers({ "content-type": "application/json" });
  try {
    for (const [name, value] of Object.entries(extra ?? {})) {
      if (name.toLowerCase() === "x-goog-api-key") continue;
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    }
  } catch {
    throw new Error("Invalid Gemini Decisions request headers.");
  }
  try {
    headers.set("x-goog-api-key", key);
  } catch {
    // The error quotes the whole key.
    throw new KeyFailure("the stored key holds characters no key has, such as a line break", REST.rejected);
  }
  return headers;
}

function inputOf({ state, images = [] }: ClassifierContext): unknown {
  const text = JSON.stringify(state);
  if (!images.length) return text;
  return [
    { type: "text", text },
    ...images.map(({ data, mimeType }) => ({ type: "image", data, mime_type: mimeType })),
  ];
}

function usageOf(counts: unknown, model: DecisionModel): Usage | undefined {
  const count = (name: string): number => {
    const value = isRecord(counts) ? counts[name] : undefined;
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
  };
  const [input, output] = [count("total_input_tokens"), count("total_output_tokens")];
  const totalTokens = count("total_tokens") || input + output;
  if (!totalTokens) return undefined;
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const usage: Usage = { input, output, cacheRead: 0, cacheWrite: 0, totalTokens, cost };
  calculateCost(model, usage);
  return usage;
}

// A transport or gateway can quote a request header, even in a non-JSON response.
function diagnostic(detail: string, slots: readonly KeySlot[], options: ClassifierOptions): string {
  const headers = Object.values(options.headers ?? {}).filter((value) => value && value.length >= 8);
  const values = [...slots.map((slot) => slot.key), options.apiKey, ...headers].filter((value): value is string =>
    Boolean(value),
  );
  for (const value of values.sort((a, b) => b.length - a.length)) detail = detail.replaceAll(value, "[redacted]");
  return plainLine(detail).slice(0, 500 * Math.max(1, slots.length));
}

export class DecisionsClient {
  readonly #pool: KeyPool;
  readonly #timeoutMs: () => number;
  readonly #baseUrl: string;

  constructor(pool: KeyPool, timeoutMs: () => number, baseUrl: string) {
    this.#baseUrl = baseUrl;
    this.#pool = pool;
    this.#timeoutMs = timeoutMs;
  }

  /** Pi expects a failure as a result, not as a rejection. */
  async classify(
    model: DecisionModel,
    context: ClassifierContext,
    options: ClassifierOptions = {},
  ): Promise<ClassifierResult> {
    const { api, provider, id } = model;
    const result = { api, provider, model: id, timestamp: Date.now() };
    let slots: KeySlot[] = [];
    try {
      options.signal?.throwIfAborted();
      slots = this.#pool.inTurn();
      if (!slots.length && options.apiKey) slots.push({ id: "GEMINI_API_KEY", key: options.apiKey });
      if (!slots.length) throw new Error(NO_KEY);
      const questionnaire = new Questionnaire(context.questions);
      const payload: unknown = { model: id, input: inputOf(context), questions: questionnaire.wire };
      const replacement = await options.onPayload?.(payload, model);
      const body = JSON.stringify(replacement === undefined ? payload : replacement);
      const reply = parsed(await this.#ask(slots, model, body, options));
      if (!reply) throw new Error("Gemini Decisions returned invalid JSON");
      if (!isRecord(reply.answers)) throw new Error("Gemini Decisions returned no answers");
      const usage = usageOf(reply.usage, model);
      return { ...result, answers: questionnaire.read(reply.answers), stopReason: "stop", ...(usage ? { usage } : {}) };
    } catch (error) {
      const aborted = options.signal?.aborted;
      const message = aborted ? "Request aborted" : diagnostic(errorMessage(error), slots, options);
      return { ...result, answers: {}, stopReason: aborted ? "aborted" : "error", errorMessage: message };
    }
  }

  async #ask(
    slots: readonly KeySlot[],
    model: DecisionModel,
    body: string,
    options: ClassifierOptions,
  ): Promise<string> {
    const failures: string[] = [];
    for (const slot of slots) {
      try {
        const reply = await this.#post(slot, model, body, options);
        this.#pool.recover(slot);
        return reply;
      } catch (error) {
        if (!(error instanceof KeyFailure)) throw error;
        this.#pool.rest(slot, error.restMs);
        failures.push(`${slot.id}: ${diagnostic(error.message, slots, options).slice(0, 300)}`);
      }
    }
    const keys = slots.length === 1 ? "its only key" : `all ${slots.length} keys`;
    throw new Error(`Gemini Decisions failed with ${keys}: ${failures.join("; ")}`);
  }

  async #post({ id, key }: KeySlot, model: DecisionModel, body: string, options: ClassifierOptions): Promise<string> {
    const { signal, onResponse, fetch: send = fetch, timeoutMs = this.#timeoutMs() } = options;
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(timeoutMs);
    const reach = async <T>(step: () => Promise<T>): Promise<T> => {
      try {
        return await step();
      } catch (error) {
        if (signal?.aborted) throw error;
        const reason = timeout.aborted ? `timed out after ${Math.round(timeoutMs / 1000)}s` : errorMessage(error);
        throw new KeyFailure(reason, REST.unreachable);
      }
    };
    const headers = headersFor(key, options.headers);
    const response = await reach(() =>
      send(`${(model.baseUrl || this.#baseUrl).replace(/\/+$/, "")}/decisions`, {
        method: "POST",
        redirect: "manual",
        headers,
        body,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }),
    );
    try {
      await onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers) }, model);
    } catch {
      // What the caller does with it never fails the request.
    }
    signal?.throwIfAborted();
    if (response.status >= 300 && response.status < 400) {
      // Followed, it would carry the key and the question to another site.
      await response.body?.cancel();
      throw new Error(
        `Gemini Decisions refused a redirect (HTTP ${response.status}). Configure the final endpoint directly.`,
      );
    }
    const text = await reach(() => response.text());
    signal?.throwIfAborted();
    if (response.ok) return text;
    const message = describe(response.status, text);
    const restMs = restAfter(response, text);
    if (restMs === undefined) throw new Error(`Gemini Decisions (${id}): ${message}`);
    throw new KeyFailure(message, restMs);
  }
}
