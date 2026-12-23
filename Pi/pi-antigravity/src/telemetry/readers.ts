import type { Accounts } from "../accounts/accounts.ts";
import { agyAppDataDir } from "../agy/files.ts";
import { TelemetryReader } from "./reader.ts";

/** A reader for each account's data folder; an account whose home changed gets a new one. */
export class TelemetryReaders {
  readonly #accounts: Pick<Accounts, "active">;
  readonly #readers = new Map<string, TelemetryReader>();

  constructor(accounts: Pick<Accounts, "active">) {
    this.#accounts = accounts;
  }

  for(accountId: string | undefined): TelemetryReader {
    const folder = this.#accounts.active(accountId)?.appDataDir ?? agyAppDataDir();
    const known = this.#readers.get(folder);
    if (known) return known;
    const reader = new TelemetryReader(folder);
    this.#readers.set(folder, reader);
    return reader;
  }

  dispose(): void {
    for (const reader of this.#readers.values()) reader.dispose();
    this.#readers.clear();
  }
}
