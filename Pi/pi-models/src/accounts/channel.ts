import type { SignIn } from "../host/auth-file.ts";
import { isRecord } from "../kit/json.ts";
import { plainLine } from "../kit/text.ts";

/** One account: a provider and auth.json slot `<company>-<sub|api>-<number>` over the built-in provider `base`. */
export interface Channel {
  readonly id: string;
  readonly base: string;
  readonly auth: SignIn;
  /** Its name in /login and /model. */
  readonly account: string;
}

export interface AccountSet {
  readonly channels: readonly Channel[];
  /** Names the user gave built-in providers in /login. */
  readonly labels: Readonly<Record<string, string>>;
}

export interface Kind {
  readonly auth: SignIn;
  readonly suffix: "sub" | "api";
  accountName(number: number): string;
}

/** The two ways to sign in, in the order accounts are listed. */
export const KINDS: readonly Kind[] = [
  { auth: "oauth", suffix: "sub", accountName: (number) => `account ${number}` },
  { auth: "api_key", suffix: "api", accountName: (number) => `API key ${number}` },
];

/** Where a company's sign-ins belong to different built-in providers. Any other provider is its own company. */
const COMPANIES: Readonly<Record<string, Partial<Record<Kind["suffix"], string>>>> = {
  anthropic: { sub: "anthropic", api: "anthropic" },
  openai: { sub: "openai-codex", api: "openai" },
  // openai-sub-* is older than OpenAI's own ChatGPT sign-in and always means Codex.
  "openai-chatgpt": { sub: "openai" },
  google: { sub: "google-ai-ultra", api: "google" },
  kimi: { sub: "kimi-coding", api: "kimi-coding" },
};

export function companyOf(base: string, { suffix }: Kind): string {
  return Object.keys(COMPANIES).find((company) => COMPANIES[company]?.[suffix] === base) ?? base;
}

export function baseOf(company: string, { suffix }: Kind): string {
  return COMPANIES[company]?.[suffix] ?? company;
}

const ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
const ID_PARTS = /^([a-z0-9][a-z0-9-]*?)-(sub|api)-(\d{1,4})$/;
const NUMBERS = 10_000;

interface IdParts {
  readonly company: string;
  readonly kind?: Kind;
  readonly number: number;
}

export function idParts(id: string): IdParts {
  const [, company = id, suffix, number = 0] = ID_PARTS.exec(id) ?? [];
  const kind = KINDS.find((item) => item.suffix === suffix);
  return { company, ...(kind ? { kind } : {}), number: Number(number) };
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim()) || undefined;

const displayName = (value: unknown): string | undefined => plainLine(text(value) ?? "").trim() || undefined;

function parseChannel(entry: unknown): Channel | undefined {
  if (!isRecord(entry)) return undefined;
  const [id, base] = [text(entry.id), text(entry.base)];
  const auth = KINDS.find((kind) => kind.auth === entry.auth)?.auth;
  return id && ID.test(id) && base && auth ? { id, base, auth, account: displayName(entry.account) ?? id } : undefined;
}

export function parseAccounts(stored: unknown): { accounts: AccountSet; warnings: string[] } {
  const { channels: entries, labels } = isRecord(stored) ? stored : {};
  const channels = new Map<string, Channel>();
  const warnings: string[] = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const channel = parseChannel(entry);
    if (channel && !channels.has(channel.id)) channels.set(channel.id, channel);
    else {
      const id: unknown = isRecord(entry) ? entry.id : entry;
      warnings.push(
        `Skipped account channel ${JSON.stringify(id ?? null)}: it needs a unique id, a base provider and auth oauth|api_key.`,
      );
    }
  }
  const names = Object.entries(isRecord(labels) ? labels : {}).flatMap(([id, name]) => {
    const label = displayName(name);
    return label ? [[id, label] as const] : [];
  });
  return { accounts: { channels: [...channels.values()], labels: Object.fromEntries(names) }, warnings };
}

/** Where an id repeats, the first set's channel and label stay. */
export function mergeAccounts(first: AccountSet, second: AccountSet): AccountSet {
  const known = new Set(first.channels.map(({ id }) => id));
  return {
    channels: [...first.channels, ...second.channels.filter(({ id }) => !known.has(id))],
    labels: { ...second.labels, ...first.labels },
  };
}

/** Companies as they first appear, and within one subscriptions before API keys, by number. */
export function orderChannels(channels: readonly Channel[]): Channel[] {
  const companies = [...new Set(channels.map(({ id }) => idParts(id).company))];
  const place = ({ id, auth }: Channel): number => {
    const { company, number } = idParts(id);
    const kind = KINDS.findIndex((item) => item.auth === auth);
    return (companies.indexOf(company) * KINDS.length + kind) * NUMBERS + number;
  };
  return channels.toSorted((a, b) => place(a) - place(b) || a.id.localeCompare(b.id));
}

/** How many accounts of its company come before each channel; a built-in provider that is signed in is account 1. */
export function channelRanks(
  channels: readonly Channel[],
  builtinSignedIn: (base: string) => boolean,
): Map<string, number> {
  const next = new Map<string, number>();
  return new Map(
    orderChannels(channels).map(({ id, base }) => {
      const { company } = idParts(id);
      const rank = next.get(company) ?? Number(builtinSignedIn(base));
      next.set(company, rank + 1);
      return [id, rank];
    }),
  );
}
