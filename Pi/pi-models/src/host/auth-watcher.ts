import { existsSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";

const SETTLE_MS = 150;
/** Pi stores a credential right after the sign-in that gave it. */
const STORED_MS = 1_000;

export class AuthWatcher {
  readonly #file: string;
  readonly #changed: () => void;
  readonly #timers = new Map<number, NodeJS.Timeout>();
  #watcher: FSWatcher | undefined;
  #disposed = false;

  constructor(file: string, changed: () => void) {
    this.#file = file;
    this.#changed = changed;
  }

  /** Not before a session starts: `pi --list-models` has none that would end it. */
  start(): void {
    if (this.#watcher || this.#disposed) return;
    try {
      // Pi writes through a link, so the folder of the file itself is the one that changes.
      const file = existsSync(this.#file) ? realpathSync(this.#file) : this.#file;
      this.#watcher = watch(dirname(file), { persistent: false }, (_event, name) => {
        // Its lock, auth.json.lock, changes with every read.
        if (name === null || name === basename(file)) this.#lookIn(SETTLE_MS);
      });
      this.#watcher.on("error", () => this.#close());
    } catch {
      // Then the next session start sees new sign-ins.
    }
    // macOS reports nothing of the first milliseconds after watch() returns.
    this.expect();
  }

  /** Looks a second from now, should the watcher miss a change that is due. */
  expect(): void {
    this.#lookIn(STORED_MS);
  }

  dispose(): void {
    this.#disposed = true;
    this.#close();
    for (const timer of this.#timers.values()) clearTimeout(timer);
  }

  #lookIn(ms: number): void {
    if (this.#disposed) return;
    clearTimeout(this.#timers.get(ms));
    this.#timers.set(ms, setTimeout(this.#changed, ms).unref());
  }

  #close(): void {
    this.#watcher?.close();
    this.#watcher = undefined;
  }
}
