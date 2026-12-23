import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../kit/json.ts";
import type { Settings } from "../settings.ts";
import { mergeAccounts, parseAccounts, type AccountSet } from "./channel.ts";

const SECTION = "accounts";

/** The accounts in config.json, next to the setting `accounts.enabled`. */
export class AccountBook {
  readonly #settings: Settings;
  #accounts: AccountSet = { channels: [], labels: {} };
  #warnings: readonly string[] = [];

  constructor(settings: Settings) {
    this.#settings = settings;
    this.#read();
  }

  get accounts(): AccountSet {
    return this.#accounts;
  }

  get warnings(): readonly string[] {
    return this.#warnings;
  }

  /** A sign-in stays available in this session even if the file cannot be saved. */
  add(incoming: AccountSet): boolean {
    const held = mergeAccounts(this.#accounts, incoming);
    if (isDeepStrictEqual(held, this.#accounts)) return false;
    this.#accounts = held;
    this.#settings.updateSection(SECTION, (stored) => {
      const record = stored === undefined ? {} : stored;
      if (
        !isRecord(record) ||
        (record.channels !== undefined && !Array.isArray(record.channels)) ||
        (record.labels !== undefined && !isRecord(record.labels))
      )
        throw new Error("Invalid accounts section; fix config.json before adding an account.");
      const { accounts } = parseAccounts(record);
      const known = new Set(accounts.channels.map((entry) => entry.id));
      const added = incoming.channels.filter((entry) => !known.has(entry.id));
      // Do not normalize away skipped entries or fields a newer version might understand.
      return {
        ...record,
        channels: [...(record.channels ?? []), ...added],
        labels: { ...incoming.labels, ...record.labels },
      };
    });
    this.#read();
    return true;
  }

  #read(): void {
    const { accounts, warnings } = parseAccounts(this.#settings.section(SECTION));
    this.#accounts = accounts;
    this.#warnings = warnings;
  }
}
