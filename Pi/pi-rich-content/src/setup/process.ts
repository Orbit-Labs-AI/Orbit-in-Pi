import { execFileSync, spawn, type ChildProcess } from "node:child_process";

interface InstallProcessOptions {
  cwd?: string;
  signal?: AbortSignal;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
}

/** Process, parent, group and start time, as ps prints them. */
const PROCESS_LINE =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/u;

interface ProcessIdentity {
  pid: number;
  parent: number;
  group: number;
  started: string;
}

/** Read bounded IDs/start times only, never command arguments or environment. */
function processTable(): Map<number, ProcessIdentity> | undefined {
  try {
    const output = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,pgid=,lstart="], {
      encoding: "utf8",
      timeout: 1000,
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LC_ALL: "C" },
    });
    const found = new Map<number, ProcessIdentity>();
    for (const line of output.split("\n").slice(0, 16_384)) {
      const [, id, parentId, groupId, started] = PROCESS_LINE.exec(line) ?? [];
      if (!started) continue;
      const [pid, parent, group] = [Number(id), Number(parentId), Number(groupId)];
      if (![pid, parent, group].every(Number.isSafeInteger) || pid <= 1 || pid === process.pid || group <= 1) continue;
      found.set(pid, { pid, parent, group, started: started.replace(/\s+/gu, " ") });
    }
    return found;
  } catch {
    return undefined;
  } // Unverifiable descendants must never be signalled from cached IDs.
}

function sameProcess(current: ProcessIdentity | undefined, original: ProcessIdentity): boolean {
  return current?.started === original.started && current.group === original.group;
}

function descendants(table: Map<number, ProcessIdentity>, root: number): Map<number, ProcessIdentity> {
  const children = new Map<number, ProcessIdentity[]>();
  for (const entry of table.values()) {
    const list = children.get(entry.parent) ?? [];
    list.push(entry);
    children.set(entry.parent, list);
  }
  const found = new Map<number, ProcessIdentity>();
  const pending = [root];
  for (const parent of pending) {
    for (const child of children.get(parent) ?? []) {
      if (child.pid === root || found.has(child.pid)) continue;
      found.set(child.pid, child);
      pending.push(child.pid);
    }
  }
  return found;
}

/** A group needs a freshly verified leader. If it has exited, signal only
 * verified individual survivors, never its stale group number. */
function signalVerified(verified: ProcessIdentity[], signal: NodeJS.Signals): void {
  const groups = new Set(verified.filter((entry) => entry.pid === entry.group).map((entry) => entry.group));
  const send = (pid: number) => {
    try {
      process.kill(pid, signal);
    } catch {
      /* Already exited. */
    }
  };
  for (const group of groups) send(-group);
  for (const entry of verified) if (!groups.has(entry.group)) send(entry.pid);
}

/** The installer's process tree, signalled only through freshly verified identities. */
class InstallTree {
  closed = false;
  readonly #child: ChildProcess;
  readonly #root: ProcessIdentity | undefined;
  // Brew uses separate groups; retain identities across reparenting, not bare PIDs.
  readonly #tracked = new Map<number, ProcessIdentity>();

  constructor(child: ChildProcess, grouped: boolean) {
    this.#child = child;
    const initial = grouped && child.pid ? processTable()?.get(child.pid) : undefined;
    this.#root = initial?.parent === process.pid && initial.group === child.pid ? initial : undefined;
  }

  #liveChild(): boolean {
    return !this.closed && this.#child.exitCode === null && this.#child.signalCode === null;
  }

  #direct(signal: NodeJS.Signals): void {
    if (!this.#liveChild()) return;
    try {
      this.#child.kill(signal);
    } catch {
      /* Already exited. */
    }
  }

  kill(signal: NodeJS.Signals): void {
    const root = this.#root;
    const table = root ? processTable() : undefined;
    if (!root || !table) {
      this.#direct(signal);
      return;
    }
    const rootAlive = this.#liveChild() && sameProcess(table.get(root.pid), root);
    // Never discover children beneath a recycled launcher PID.
    if (rootAlive) for (const [pid, entry] of descendants(table, root.pid)) this.#tracked.set(pid, entry);
    for (const [pid, original] of this.#tracked) if (!sameProcess(table.get(pid), original)) this.#tracked.delete(pid);
    signalVerified([...this.#tracked.values(), ...(rootAlive ? [root] : [])], signal);
  }
}

/** One installer run: its timeout, cancellation and final cleanup. */
class InstallRun {
  killed = false;
  readonly #tree: InstallTree;
  readonly #signal: AbortSignal | undefined;
  readonly #timeout: ReturnType<typeof setTimeout>;
  readonly #onAbort = () => this.abort();
  #escalation: ReturnType<typeof setTimeout> | undefined;

  constructor(child: ChildProcess, grouped: boolean, options: InstallProcessOptions) {
    this.#tree = new InstallTree(child, grouped);
    this.#signal = options.signal;
    this.#timeout = setTimeout(this.#onAbort, options.timeout ?? 15 * 60_000);
    options.signal?.addEventListener("abort", this.#onAbort, { once: true });
  }

  abort(): void {
    if (this.killed) return;
    this.killed = true;
    this.#tree.kill("SIGINT"); // Homebrew forwards Interrupt to its command's separate group.
    this.#escalation = setTimeout(() => this.#tree.kill("SIGKILL"), 1000);
  }

  /** After the launcher exits, finish off any verified survivors of a cancelled run. */
  finish(): void {
    this.#tree.closed = true;
    clearTimeout(this.#timeout);
    if (this.killed) this.#tree.kill("SIGKILL");
    clearTimeout(this.#escalation);
    this.#signal?.removeEventListener("abort", this.#onAbort);
  }
}

const INSTALL_ENV = {
  NONINTERACTIVE: "1",
  HOMEBREW_NO_AUTO_UPDATE: "1",
  HOMEBREW_NO_ANALYTICS: "1",
  HOMEBREW_NO_ENV_HINTS: "1",
  HOMEBREW_NO_SUDO: "1",
};

/** No shell, terminal input, captured installer output, or persistent logs. */
export function runInstallCommand(
  command: string,
  args: string[],
  options: InstallProcessOptions = {},
): Promise<{ code: number; killed: boolean }> {
  if (options.signal?.aborted) return Promise.resolve({ code: -1, killed: true });
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== "win32";
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: false,
      detached: grouped,
      stdio: "ignore",
      env: { ...process.env, ...options.env, ...INSTALL_ENV },
    });
    const run = new InstallRun(child, grouped, options);
    child.once("error", () => {
      run.finish();
      reject(new Error("The installation command could not be started."));
    });
    child.once("close", (code) => {
      run.finish();
      resolve({ code: code ?? -1, killed: run.killed });
    });
    if (options.signal?.aborted) run.abort();
  });
}
