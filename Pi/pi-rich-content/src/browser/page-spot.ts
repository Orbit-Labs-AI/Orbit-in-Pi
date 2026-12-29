import { pageFile } from "../documents/page-files.ts";
import { validSpot } from "../documents/spot.ts";
import { isRecord } from "../kit/json.ts";
import type { PageScripts } from "./page-session.ts";

export const SPOT_BINDING = "__piSpot";
const MAX = 4096;

/** The first load can finish before or after Pi asks for a place. A later reload never takes the reader there again. */
export class PageSpot {
  readonly #scripts: PageScripts;
  readonly #moved: (spot: unknown) => void;
  #ready = false;
  #wanted: unknown;
  #last: unknown;

  constructor(scripts: PageScripts, moved: (spot: unknown) => void) {
    this.#scripts = scripts;
    this.#moved = moved;
  }

  install(): Promise<void> {
    return this.#scripts.install(
      SPOT_BINDING,
      `
      ${pageFile("spot.js")}
      globalThis.piSpot = globalThis.piSpot(post);
    `,
    );
  }

  heard(payload: unknown): void {
    if (typeof payload !== "string" || payload.length > MAX) return;
    const message: unknown = JSON.parse(payload);
    if (!isRecord(message)) return;
    if (message.ready === true) {
      this.#ready = true;
      this.#last = undefined;
      if (this.#wanted !== undefined) this.goBack(this.#wanted);
    } else if (validSpot(message.spot)) {
      this.#last = message.spot;
      this.repeat();
    }
  }

  /** Says the place again. Pi forgets it with a page that is hidden, or left for another one. */
  repeat(): void {
    if (this.#last !== undefined) this.#moved(this.#last);
  }

  goBack(spot: unknown): void {
    if (!this.#ready) {
      this.#wanted = spot;
      return;
    }
    this.#wanted = undefined;
    const expression = `void globalThis.piSpot?.goBack(${JSON.stringify(spot)})`;
    const sent = this.#scripts.run(expression);
    // A reload or closing the page can end the document before the message reaches it.
    void sent.catch(() => undefined);
  }
}
