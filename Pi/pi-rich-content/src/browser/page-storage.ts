import { readJsonRecord, writeFileAtomic } from "../kit/json.ts";
import type { PageSession } from "./page-session.ts";

const MAX_LENGTH = 1_000_000;

/**
 * What a page left in localStorage, so a checklist is still ticked in the next session. It is kept outside the page's
 * folder: a project never gains files it did not ask for.
 */
export class PageStorage {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  read(): Record<string, string> {
    const entries = Object.entries(readJsonRecord(this.#file));
    return Object.fromEntries(entries.filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  }

  async save(session: PageSession): Promise<void> {
    const state = await session.evaluate<unknown>("JSON.stringify(localStorage)", 1000);
    if (typeof state !== "string" || state.length > MAX_LENGTH || state === JSON.stringify(this.read())) return;
    writeFileAtomic(this.#file, state);
  }
}
