import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { isAlive } from "../protocol.mjs";

/** A missing tmux socket need not mean a lost runner. Never trust a recorded PID alone, even for the same user. */
export async function isRunner(pid: number, runner: string, folder: string): Promise<boolean> {
  if (!isAlive(pid)) return false;
  try {
    const { stdout } = await promisify(execFile)(
      "/bin/ps",
      ["-ww", "-p", String(pid), "-o", "pgid=", "-o", "command="],
      { timeout: 1_000 },
    );
    const line = stdout.trim();
    return Number(line.split(/\s+/, 1)[0]) === pid && ` ${line} `.includes(` ${runner} ${folder} `);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 1 && "stderr" in error && error.stderr === "")
      return false;
    if (isAlive(pid)) throw error;
    return false;
  }
}

type Verify = () => Promise<number | undefined>;

/** A process and everything it started that stayed in its group. */
export class ProcessGroup {
  readonly #leader: number;
  readonly #verify: Verify | undefined;

  private constructor(leader: number, verify?: Verify) {
    this.#leader = leader;
    this.#verify = verify;
  }

  /** Never the group of this Pi, nor every process of the user (-1). */
  static of(leader: number | undefined, verify?: Verify): ProcessGroup | undefined {
    if (
      leader === undefined ||
      !Number.isInteger(leader) ||
      leader <= 1 ||
      leader > 0x7fff_ffff ||
      leader === process.pid
    )
      return undefined;
    return new ProcessGroup(leader, verify);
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
    if (live && (await this.#verify?.()) !== this.#leader) return false;
    try {
      process.kill(-this.#leader, signal);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return false;
      if (code === "EPERM") {
        // On macOS the last member may be exiting. Only ESRCH is proof: never retry a refused signal.
        await delay(25);
        try {
          process.kill(-this.#leader, 0);
        } catch (probe) {
          if ((probe as NodeJS.ErrnoException).code === "ESRCH") return false;
        }
      }
      throw error;
    }
  }
}
