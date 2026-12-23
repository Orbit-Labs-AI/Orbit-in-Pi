import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ActiveSession } from "./sessions/active.ts";

/** Pi as the plugin reaches it. Every session gets an API of its own, and that of the session before throws at every use. */
export class PiHost {
  readonly session = new ActiveSession();
  #pi: ExtensionAPI;

  constructor(pi: ExtensionAPI) {
    this.#pi = pi;
  }

  get pi(): ExtensionAPI {
    return this.#pi;
  }

  attach(pi: ExtensionAPI): void {
    this.#pi = pi;
  }
}
