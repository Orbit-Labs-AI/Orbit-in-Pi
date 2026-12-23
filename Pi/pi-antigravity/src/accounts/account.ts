import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { agyGeminiDir } from "../agy/files.ts";
import { PROVIDER_ID } from "../identity.ts";
import { accountHomeDir } from "../state/paths.ts";
import { accountEnvironment, OF_PI, type EnvironmentChanges } from "./environment.ts";
import { prepareHome } from "./home.ts";

/** An account as config.json lists it. */
export interface AccountEntry {
  /** Its provider in Pi, such as `antigravity-1` or `antigravity-work`. */
  readonly id: string;
  readonly label: string;
  /** A home of the user's choice, which this package never deletes. */
  readonly home?: string;
}

const ACCOUNT_ID = new RegExp(`^${PROVIDER_ID}-[a-z0-9][a-z0-9-]{0,48}$`);
const SEPARATOR = "::";

/** Whether a provider of Pi is an Antigravity account, configured or not. */
export function isAccountId(id: string | undefined): id is string {
  return id !== undefined && ACCOUNT_ID.test(id);
}

/** The key of an account's binding in sessions.json; early releases had one account and the bare session id. */
export function accountSessionKey(piSessionId: string, accountId: string = PROVIDER_ID): string {
  return accountId === PROVIDER_ID ? piSessionId : `${piSessionId}${SEPARATOR}${accountId}`;
}

export function parseAccountSessionKey(key: string): { piSessionId: string; accountId: string } {
  const at = key.lastIndexOf(SEPARATOR);
  const accountId = key.slice(at + SEPARATOR.length);
  return at > 0 && isAccountId(accountId)
    ? { piSessionId: key.slice(0, at), accountId }
    : { piSessionId: key, accountId: PROVIDER_ID };
}

/** An Antigravity account. It has a home of its own, where agy keeps its sign-in and its conversations. */
export class Account {
  readonly id: string;
  readonly label: string;
  readonly rank: number;
  readonly home: string;
  /** Whether its home is one this package made, and may delete. */
  readonly isManaged: boolean;

  readonly #original: unknown;

  constructor(entry: AccountEntry, rank = 0, agentDir?: string, original: unknown = entry) {
    this.#original = original;
    const own = resolve(accountHomeDir(entry.id, agentDir));
    this.id = entry.id;
    this.label = entry.label;
    this.rank = rank;
    this.home = entry.home ? resolve(entry.home) : own;
    this.isManaged = this.home === own;
  }

  matches(stored: unknown): boolean {
    return isDeepStrictEqual(this.#original, stored);
  }

  /** The name the user gave it; undefined while that is only its id. */
  get name(): string | undefined {
    return this.label && this.label !== this.id ? this.label : undefined;
  }

  get geminiDir(): string {
    return join(this.home, ".gemini");
  }

  get appDataDir(): string {
    return join(this.geminiDir, "antigravity-cli");
  }

  get tokenFile(): string {
    return join(this.appDataDir, "antigravity-oauth-token-unified");
  }

  /** Whether agy keeps a sign-in for it. */
  get hasToken(): boolean {
    return existsSync(this.tokenFile);
  }

  prepare(shared: string = agyGeminiDir()): this {
    prepareHome(this.home, shared);
    return this;
  }

  /** For a pane, which has a terminal of its own. */
  environmentChanges(base?: NodeJS.ProcessEnv): EnvironmentChanges {
    return accountEnvironment(this.home, base);
  }

  /** For a process of Pi's. */
  environment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const { unset, set } = this.environmentChanges(base);
    const kept = Object.entries(base).filter(([name]) => ![...OF_PI, ...unset].includes(name));
    return { ...Object.fromEntries(kept), ...set };
  }
}
