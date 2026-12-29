import { PROVIDER_ID } from "../identity.ts";
import { errorMessage } from "../kit/text.ts";
import { JsonRpcResponseError, JsonRpcTimeoutError } from "./jsonrpc.ts";

const NO_SUCH_SESSION = -32002;
const NO_SUCH_METHOD = -32601;

/** The account is not signed in: no other process and no other profile would do better. */
export class AcpAuthError extends Error {}

/** Another process may hold the database. The turn fails unsent, in words that make Pi try again by itself. */
export class AgyConversationUnavailableError extends Error {
  constructor(reason: string) {
    const cause = reason.length > 200 ? `${reason.slice(0, 200)}…` : reason;
    super(
      `AGY could not open this session's conversation (${cause}). Nothing was sent; try your request again. /agy unbind starts a new conversation from Pi's history instead.`,
    );
  }
}

export function isSessionNotFoundError(error: unknown): boolean {
  if (error instanceof JsonRpcResponseError && error.code === NO_SUCH_SESSION) return true;
  const said = errorMessage(error);
  return /trajectory not found|(?:session|conversation)(?:\s+["']?[^"'\s]+["']?)?\s+not found/i.test(said);
}

export function isMethodMissing(error: unknown): boolean {
  return error instanceof JsonRpcResponseError && error.code === NO_SUCH_METHOD;
}

const FORBIDDEN = /\b403\b|permission[_\s-]?denied/i;
const SIGNED_OUT =
  /missing.*scope|(?:invalid|expired).*token|please\s+sign\s+in|not\s+signed\s+in|unauthenticated|login\s+required/i;

/** A 403 for a policy, billing or a permission is no sign-in problem. */
const isRefusal = (text: string): boolean => FORBIDDEN.test(text) && !SIGNED_OUT.test(text);

const signInAdvice = (accountId: string): string => `Run /agy login ${accountId} to sign in.`;

export function translateAcpError(method: string, error: unknown, accountId: string = PROVIDER_ID): Error {
  if (error instanceof JsonRpcTimeoutError && ["session/new", "session/resume", "session/load"].includes(method)) {
    error.message += ` (check Google sign-in via /agy login ${accountId} or network connectivity)`;
    return error;
  }
  if (!(error instanceof JsonRpcResponseError)) return error instanceof Error ? error : new Error(String(error));
  const { detail } = error;
  if (!isRefusal(detail) && /auth|sign.?in|logged.?in|oauth|credential/i.test(detail))
    return new AcpAuthError(
      `ACP authentication required for ${method} (${accountId}): ${detail}. ${signInAdvice(accountId)}`,
    );
  error.message = detail;
  return error;
}

interface Trouble {
  readonly kind: "quota" | "auth" | "network";
  readonly pattern: RegExp;
  readonly status?: number;
  /** Whether the message says already what to do. */
  readonly advised: RegExp;
  advice(accountId: string): string;
}

const TROUBLES: readonly Trouble[] = [
  {
    kind: "quota",
    pattern:
      /\b429\b|resource_exhausted|hard_throttle|overlimitexception|rate.?limit|quota|prepaid.*credits?|\b5h\b|5-?hour|weekly\s+limit|usage\s+limit|too\s+many\s+requests|exhausted your capacity/i,
    status: 429,
    advised: /\/usage/i,
    advice: () => "Run /agy usage to check quota or /model to switch.",
  },
  {
    kind: "auth",
    pattern:
      /please\s+sign\s+in|sign\s+in\s+to\s+view|user\s+interaction\s+is\s+not\s+allowed|unauthenticated|not\s+authenticated|authentication\s+required|not\s+signed\s+in|oauth.*(?:fail|expired|error|token.*missing)|invalid\s+credentials|login\s+required/i,
    advised: /agy.*sign.?in|sign.?in.*agy|\/agy\s+(?:accounts\s+)?login/i,
    advice: signInAdvice,
  },
  {
    kind: "network",
    pattern:
      /tls\s+handshake\s+timeout|unexpected\s+eof|no\s+such\s+host|dial\s+tcp|econnreset|econnrefused|etimedout|enotfound|context\s+deadline\s+exceeded/i,
    advised: /check connectivity|retry/i,
    advice: () => "Transient TLS/network error reaching Antigravity backend; check connectivity or retry.",
  },
];

interface ExplainedError {
  readonly message: string;
  readonly kind?: Trouble["kind"];
  readonly status?: number;
}

/** The message of a failed turn, with advice where there is some and it does not hold it yet. */
export function explainAgyError(raw: string, accountId: string): ExplainedError {
  const said = raw.trim() || "Antigravity turn failed";
  const trouble = TROUBLES.find(({ kind, pattern }) => pattern.test(said) && !(kind === "auth" && isRefusal(said)));
  const named = trouble?.status ?? Number(/\b[45]\d\d\b/.exec(said)?.[0] ?? 0);
  const message = !trouble || trouble.advised.test(said) ? said : `${said} — ${trouble.advice(accountId)}`;
  // Pi retries a transient 429, but not "quota exceeded". A connection reset is not a quota reset.
  const reset =
    trouble?.kind === "quota" &&
    /\b(?:quota|(?:usage|weekly|daily|5-?hour) limit) (?:will (?:be )?)?resets? (?:at|in|after|on)\b/i.test(said);
  return {
    message: reset && !/quota exceeded/i.test(said) ? `Quota exceeded: ${message}` : message,
    ...(trouble ? { kind: trouble.kind } : {}),
    ...(named ? { status: named } : {}),
  };
}
