import { execFile } from "node:child_process";
import { lstat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";
import type { Worker } from "node:worker_threads";

const PROFILE = /^pi-rich-visual-[A-Za-z0-9]+$/;
const exec = promisify(execFile);
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
// PID alone does not establish ownership: check the direct parent and start time.
async function browserIdentity(pid: number): Promise<string | undefined> {
  try {
    if (process.platform !== "darwin" && process.platform !== "linux") throw new Error("Process identity unavailable.");
    const { stdout } = await exec("/bin/ps", ["-p", String(pid), "-o", "pid=,ppid=,stat=,lstart="], {
      timeout: 1000,
      maxBuffer: 4096,
    });
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(stdout);
    if (!match) throw new Error("Process identity unavailable.");
    // A wedged worker cannot reap a zombie, but the child is already gone.
    if (Number(match[1]) !== pid || Number(match[2]) !== process.pid || match[3]?.startsWith("Z")) return undefined;
    return `${match[1]}:${match[2]}:${match[4]}`;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return undefined; // ps: no such PID.
    throw new Error("Process identity unavailable.");
  }
}

function privateProfile(path: unknown): path is string {
  return typeof path === "string" && dirname(path) === tmpdir() && PROFILE.test(basename(path));
}

async function removeProfile(path: string) {
  if (!privateProfile(path)) return;
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    /* Best-effort cleanup, without emitting private paths. */
  }
}

export interface BrowserOptions {
  identifyBrowser?: (pid: number) => Promise<string | undefined>;
  killBrowser?: (pid: number) => void;
  removeProfile?: (path: string) => Promise<void>;
}

interface Owner {
  pid: number;
  profile: string;
  identity?: string;
}

export class BrowserGuard {
  readonly #worker: Worker;
  readonly #options: BrowserOptions;
  readonly #shutdownMs: number;
  #exited = false;
  #stopped!: () => void;
  readonly #shutdown = new Promise<void>((resolve) => {
    this.#stopped = resolve;
  });
  #identifying?: Promise<void>;
  owner?: Owner;

  constructor(worker: Worker, options: BrowserOptions, shutdownMs: number) {
    this.#worker = worker;
    this.#options = options;
    this.#shutdownMs = shutdownMs;
    worker.on("message", (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const { type, pid, profile } = message as Record<string, unknown>;
      if (type === "browser-started") this.#claim(pid, profile);
      if (type === "browser-stopped" && this.owner?.pid === pid) this.owner = undefined;
      if (type === "shutdown") this.#stopped();
    });
    worker.on("exit", () => {
      this.#exited = true;
      this.#stopped();
    });
  }

  #acknowledge(pid: unknown, ok: boolean) {
    try {
      this.#worker.postMessage({ type: "browser-owned", pid, ok });
    } catch {
      // A retiring worker may be gone; keep its record for cleanup.
    }
  }

  #claim(pid: unknown, profile: unknown) {
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1 || !privateProfile(profile) || this.owner) {
      this.#acknowledge(pid, false);
      return;
    }
    const owner: Owner = { pid, profile };
    this.owner = owner;
    this.#identifying = this.#identify(owner);
  }

  async #identify(owner: Owner) {
    try {
      owner.identity = await (this.#options.identifyBrowser ?? browserIdentity)(owner.pid);
    } catch {
      owner.identity = undefined;
    }
    this.#acknowledge(owner.pid, !!owner.identity && this.owner === owner);
  }

  async #killOwned(): Promise<boolean> {
    await this.#identifying;
    const owner = this.owner;
    if (!owner) return true;
    const identify = this.#options.identifyBrowser ?? browserIdentity;
    let current: string | undefined;
    try {
      current = await identify(owner.pid);
    } catch {
      return false;
    }
    // A changed identity proves that the original child exited. Never signal
    // the replacement, even if its PID happens to be reused by another Chrome.
    if (current && current === owner.identity) {
      if (!(await this.#killAndWait(owner, identify))) return false;
    } else if (!owner.identity && current) return false;
    try {
      await (this.#options.removeProfile ?? removeProfile)(owner.profile);
    } catch {
      /* Best-effort; the profile path is never reported. */
    }
    this.owner = undefined;
    return true;
  }

  async #killAndWait(owner: Owner, identify: (pid: number) => Promise<string | undefined>): Promise<boolean> {
    try {
      if (this.#options.killBrowser) this.#options.killBrowser(owner.pid);
      else process.kill(owner.pid, "SIGKILL");
    } catch {
      return false;
    }
    for (let i = 0; i < 20; i++) {
      try {
        if ((await identify(owner.pid)) !== owner.identity) return true;
      } catch {
        return false;
      }
      if (i === 19) return false;
      await wait(50);
    }
    return false;
  }

  async dispose() {
    try {
      this.#worker.postMessage({ type: "shutdown" });
    } catch {
      // Exited worker: the watchdog still owns its browser.
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.#shutdown,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.#shutdownMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    // Do not terminate the thread or start another browser with an unverified child still alive.
    if (!(await this.#killOwned())) throw new Error("Visual browser cleanup could not be verified.");
    if (!this.#exited) await this.#worker.terminate();
  }
}
