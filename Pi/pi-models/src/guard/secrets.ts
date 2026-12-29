import { storedKey, type StoredKey } from "../host/auth-file.ts";
import { fillTemplate, isCommand, isReference } from "../host/key-template.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";

/** A secret of this length is hidden wherever it appears. A shorter one has to stand alone and look like a key. */
export const LONG = 16;
export const SHORT = 8;

const NAMES = new Set(["access", "refresh", "key", "token", "secret", "password"]);
const NAME_ENDS = /(?:token|secret|password|api_?key|private_?key|AWS_SECRET_ACCESS_KEY|AWS_BEARER_TOKEN_BEDROCK)$/i;
const NAME_MENTIONS = /token|secret|password|api_?key|private_?key/i;
/** Of a JSON Web Key (RFC 7518). */
const PRIVATE_MEMBERS = new Set(["d", "p", "q", "dp", "dq", "qi", "k"]);
/** Deeper than any credential Pi stores. */
const MAX_DEPTH = 16;

/** Counts code points only near the limit, never those of a long token. */
function atLeast(value: string, length: number): boolean {
  return value.length >= length && (value.length >= length * 2 || [...value].length >= length);
}

export function isLong(value: string): boolean {
  return atLeast(value, LONG);
}

/** Hiding the placeholder key of a local server, such as `ollama`, would garble what its commands print. */
function isSecret(value: string): boolean {
  return isLong(value) || (atLeast(value, SHORT) && /\p{L}/u.test(value) && /\p{Nd}/u.test(value));
}

type Keep = (value: string) => void;

/** What the names above a value say about it. */
interface Above {
  readonly mentioned: boolean;
  readonly privateMember: boolean;
}

function publicEndpoint(name: string, value: unknown): boolean {
  if (typeof value !== "string" || !/^token_?(?:endpoint|url|uri)$/i.test(name)) return false;
  const url = URL.parse(value);
  return !!url && /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
}

function walk(value: unknown, keep: Keep, above: Above, depth = 0): void {
  if (depth > MAX_DEPTH) return;
  if (typeof value === "string") {
    if (above.privateMember || (above.mentioned && isLong(value))) keep(value);
  } else if (Array.isArray(value)) {
    for (const item of value) walk(item, keep, above, depth + 1);
  } else if (isRecord(value)) {
    const webKey = typeof value.kty === "string";
    for (const [name, child] of Object.entries(value)) {
      if (!above.mentioned && publicEndpoint(name, child)) continue;
      const known = NAMES.has(name.toLowerCase());
      if (typeof child === "string" && (known || NAME_ENDS.test(name))) keep(child);
      const mentioned = above.mentioned || known || NAME_MENTIONS.test(name);
      walk(child, keep, { mentioned, privateMember: webKey && PRIVATE_MEMBERS.has(name) }, depth + 1);
    }
  }
}

/** The key as it is stored and as Pi fills it in, and each part of it that the slot's own environment holds. */
function keepKey({ key, env }: StoredKey, keep: Keep): void {
  if (isCommand(key)) return;
  const filled = fillTemplate(key, (name) => {
    const part = env.get(name);
    if (part) keep(part);
    return part;
  });
  if (filled) keep(filled);
  if (!isReference(key)) keep(key);
}

/** The secrets in auth.json, each with the slot it belongs to. */
export function storedSecrets(slots: Readonly<JsonRecord>): Map<string, string> {
  const found = new Map<string, string>();
  for (const [slot, credential] of Object.entries(slots)) {
    const keep: Keep = (value) => {
      const secret = value.trim();
      if (!found.has(secret) && isSecret(secret)) found.set(secret, slot);
    };
    const stored = storedKey(credential);
    if (stored) keepKey(stored, keep);
    const others = stored ? { ...(credential as JsonRecord), key: undefined } : credential;
    walk(others, keep, { mentioned: false, privateMember: false });
  }
  return found;
}
