import { watch, type FSWatcher } from "node:fs";
import { Timer } from "../system/timer.ts";

const EVERY_MS = 2_000;
/** AGY writes several files at once. */
const SETTLE_MS = 150;

interface SwarmWatchOptions {
  readonly folder: string;
  readonly onLook: () => void;
  readonly everyMs?: number;
}

/** Looks at a Swarm whenever AGY writes to its folder, and every two seconds, for its members write elsewhere. */
export class SwarmWatch {
  readonly #options: SwarmWatchOptions;
  readonly #regular = new Timer();
  readonly #soon = new Timer();
  #folder: FSWatcher | undefined;

  constructor(options: SwarmWatchOptions) {
    this.#options = options;
  }

  start(): void {
    this.#regular.every(this.#options.everyMs ?? EVERY_MS, () => this.look());
    this.look();
  }

  look(): void {
    if (!this.#regular.running) return;
    this.#watchFolder();
    this.#options.onLook();
  }

  stop(): void {
    this.#regular.stop();
    this.#soon.stop();
    this.#forgetFolder();
  }

  #watchFolder(): void {
    if (this.#folder) return;
    try {
      this.#folder = watch(this.#options.folder, () => this.#soon.after(SETTLE_MS, () => this.look()));
      this.#folder.on("error", () => this.#forgetFolder());
      this.#folder.unref();
    } catch {
      // AGY has not made it yet; the next look tries again.
    }
  }

  #forgetFolder(): void {
    this.#folder?.close();
    this.#folder = undefined;
  }
}
