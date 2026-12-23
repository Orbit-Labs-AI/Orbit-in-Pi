import { setTimeout as delay } from "node:timers/promises";
import { isAlive } from "../protocol.mjs";
import type { TaskTerminal } from "./terminal.ts";

/** A process and everything it started that stayed in its group. */
export class ProcessGroup {
  readonly #leader: number;
  readonly #terminal: TaskTerminal | undefined;

  private constructor(leader: number, terminal?: TaskTerminal) {
    this.#leader = leader;
    this.#terminal = terminal;
  }

  /** Never the group of this Pi, nor every process of the user (-1). */
  static of(leader: number | undefined, terminal?: TaskTerminal): ProcessGroup | undefined {
    if (
      leader === undefined ||
      !Number.isInteger(leader) ||
      leader <= 1 ||
      leader > 0x7fff_ffff ||
      leader === process.pid
    )
      return undefined;
    return new ProcessGroup(leader, terminal);
  }

  async stop(graceMs: number): Promise<NodeJS.Signals | undefined> {
    if (!(await this.#send("SIGTERM"))) return undefined;
    await delay(graceMs);
    return isAlive(-this.#leader) && (await this.#send("SIGKILL")) ? "SIGKILL" : "SIGTERM";
  }

  async #send(signal: NodeJS.Signals): Promise<boolean> {
    // An orphan group has no leader. A live PID, even after SIGTERM, must still belong to our pane.
    let live = true;
    try {
      process.kill(this.#leader, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false;
      live = false;
    }
    if (live && (await this.#terminal?.leader()) !== this.#leader) return false;
    try {
      process.kill(-this.#leader, signal);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw error;
    }
  }
}
