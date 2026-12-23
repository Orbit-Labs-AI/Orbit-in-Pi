import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { PROVIDER_ID } from "../identity.ts";
import type { AgySettings } from "../settings.ts";
import { plainObject, trimmedString } from "../values.ts";
import { Account, isAccountId, type AccountEntry } from "./account.ts";

const SECTION = "accounts";

const accountId = (item: unknown): string | undefined => trimmedString(plainObject(item)?.id)?.toLowerCase();

interface StoredAccount {
  readonly entry: AccountEntry;
  readonly original: unknown;
}

/** The accounts in config.json; an entry that cannot be used is left out and named in `warnings`. */
function parseAccounts(raw: unknown): { list: StoredAccount[]; warnings: string[] } {
  const list: StoredAccount[] = [];
  const warnings: string[] = [];
  const entries = plainObject(raw)?.list;
  for (const item of Array.isArray(entries) ? entries : []) {
    const entry = plainObject(item);
    const id = accountId(item);
    if (!isAccountId(id) || list.some((known) => known.entry.id === id)) {
      const shown = JSON.stringify(entry ? (entry.id ?? null) : item);
      warnings.push(`accounts.list: skipped account ${shown} (needs a unique ${PROVIDER_ID}-<slug> id)`);
      continue;
    }
    const wanted = trimmedString(entry?.home);
    // The system home holds the sign-in of the user's own agy, so it can never keep an account apart.
    const home = wanted && isAbsolute(wanted) && resolve(wanted) !== resolve(homedir()) ? wanted : undefined;
    if (wanted && !home)
      warnings.push(
        `accounts.list[${id}]: ignored home ${JSON.stringify(wanted)} (needs an absolute path other than the system home)`,
      );
    list.push({ original: item, entry: { id, label: trimmedString(entry?.label) ?? id, ...(home ? { home } : {}) } });
  }
  return { list, warnings };
}

/** The Antigravity accounts of Pi, in the order they were added. Another Pi may add or remove one at any time. */
export class Accounts {
  readonly #settings: Pick<AgySettings, "section" | "updateSection">;
  readonly #agentDir: string;

  constructor(settings: Pick<AgySettings, "section" | "updateSection">, agentDir: string = getAgentDir()) {
    this.#settings = settings;
    this.#agentDir = agentDir;
  }

  get entries(): readonly AccountEntry[] {
    return this.#read().list.map(({ entry }) => entry);
  }

  get warnings(): readonly string[] {
    return this.#read().warnings;
  }

  get all(): Account[] {
    return this.#read().list.map(({ entry, original }, rank) => new Account(entry, rank, this.#agentDir, original));
  }

  get ids(): string[] {
    return this.entries.map(({ id }) => id);
  }

  find(id: string | undefined): Account | undefined {
    const wanted = id?.trim().toLowerCase();
    return this.all.find((account) => account.id === wanted);
  }

  /** Whether a provider of Pi is one of these accounts. */
  has(providerId: string | undefined): providerId is string {
    return this.entries.some(({ id }) => id === providerId);
  }

  /** The account a command means when none is named: the one of the session's model, else the first. */
  active(providerId: string | undefined): Account | undefined {
    return this.find(providerId) ?? this.all[0];
  }

  /**
   * The account that lists the models: the first with a sign-in. The user's own agy is often not signed in (a second Mac,
   * a server), and its list would stay that of an earlier release.
   */
  get lister(): Account | undefined {
    const { all } = this;
    return all.find((account) => account.hasToken) ?? all[0];
  }

  /** The account a home would be for before it is added. */
  draft(entry: AccountEntry): Account {
    return new Account(entry, this.entries.length, this.#agentDir);
  }

  /** The lowest `antigravity-<number>` that neither an account nor `taken` has. */
  nextId(taken: ReadonlySet<string> = new Set()): string {
    const used = new Set([...this.ids, ...taken]);
    let number = 1;
    while (used.has(`${PROVIDER_ID}-${number}`)) number++;
    return `${PROVIDER_ID}-${number}`;
  }

  add(entry: AccountEntry): void {
    this.#change(entry.id, undefined, (list, index) => {
      if (index >= 0) throw new Error(`Account ${entry.id} already exists. Run /agy accounts to list every account.`);
      list.push(entry);
    });
  }

  rename(account: Account, label: string): void {
    this.#change(account.id, account, (list, index) => {
      list[index] = { ...plainObject(list[index]), label };
    });
  }

  remove(account: Account): void {
    this.#change(account.id, account, (list, index) => list.splice(index, 1));
  }

  /** Edit the raw list under the file lock. The decoded view omits entries and fields we cannot interpret. */
  #change(id: string, approved: Account | undefined, change: (list: unknown[], index: number) => void): void {
    this.#settings.updateSection(SECTION, (current = {}) => {
      const section = plainObject(current);
      if (!section || (section.list !== undefined && !Array.isArray(section.list)))
        throw new Error("Cannot edit accounts.list: expected an array in the accounts section of config.json.");
      const list: unknown[] = section.list ?? [];
      const index = list.findIndex((item) => accountId(item) === id);
      if (approved && !approved.matches(list[index]))
        throw new Error("The account changed before the edit was saved. Check /agy accounts and try again.");
      change(list, index);
      if (list.length) section.list = list;
      else delete section.list;
      return Object.keys(section).length ? section : undefined;
    });
  }

  #read(): ReturnType<typeof parseAccounts> {
    return parseAccounts(this.#settings.section(SECTION));
  }
}
