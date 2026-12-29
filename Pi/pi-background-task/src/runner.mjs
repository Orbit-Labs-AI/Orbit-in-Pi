// The process in a task's terminal: it waits until Pi saves the output, runs the command through the user's shell and
// records how it ended. A Pi of an earlier release that still runs starts this file too, with the folder alone.
import { spawn } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  FILES,
  MAX_RECORD_BYTES,
  isAlive,
  pidOf,
  RUNNER_LIMITS,
  SCHEMA_VERSION,
  SESSION_VARIABLES,
  stoppedStatus,
  writeOnce,
} from "./protocol.mjs";

const GATE_POLL_MS = 20;
const OWNER_GONE = "the Pi that started it exited";
const CLOSED = "runner terminated";

const [, , folder = "", limits = "{}"] = process.argv;
if (!folder) throw new Error("Usage: runner.mjs <task folder> [limits]");
const LIMITS = /** @type {typeof RUNNER_LIMITS} */ ({ ...RUNNER_LIMITS, ...JSON.parse(limits) });

const file = (/** @type {keyof typeof FILES} */ name) => join(folder, FILES[name]);
const messageOf = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error));

/** Never through a link and only from a file of this user: it names the command. */
function readRecord(/** @type {"meta"|"stop"|"gate"} */ name) {
  const fd = openSync(file(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid?.()) throw new Error("it is not a regular file of this user");
    if (info.size > MAX_RECORD_BYTES) throw new Error("the task record is too large");
    const text = readFileSync(fd, "utf8");
    if (name === "gate" && text === "start\n") return undefined;
    return /** @type {unknown} */ (JSON.parse(text));
  } finally {
    closeSync(fd);
  }
}

function readMeta() {
  const meta = /** @type {import("./records/task.ts").TaskMeta} */ (readRecord("meta"));
  if (
    meta?.schemaVersion !== SCHEMA_VERSION ||
    typeof meta.command !== "string" ||
    typeof meta.cwd !== "string" ||
    typeof meta.shell !== "string"
  )
    throw new Error("invalid task metadata");
  return meta;
}

function requestedStop() {
  try {
    const { reason } = /** @type {{reason:string}} */ (readRecord("stop"));
    return reason;
  } catch {
    return undefined;
  }
}

function record(/** @type {"result" | "stop"} */ name, /** @type {unknown} */ value) {
  try {
    writeOnce(file(name), value);
  } catch {
    // In a folder that is gone nobody reads it, but the command still has to end. Printing could block, see below.
  }
}

/** One run of a command, from the gate to its recorded end. */
class Run {
  #meta;
  #recorded = false;
  #ending = false;
  #child = /** @type {import("node:child_process").ChildProcess | undefined} */ (undefined);
  #startedAt = /** @type {string | undefined} */ (undefined);

  constructor(/** @type {ReturnType<typeof readMeta>} */ meta) {
    this.#meta = meta;
  }

  handleSignals() {
    // Without a handler Node prints an uncaught error, for which it opens the terminal again: once the pane is closed
    // that blocks for good, and such runners and their commands stayed behind for days.
    process.on("uncaughtException", (error) => {
      this.#record(null, null, messageOf(error));
      process.exit(1);
    });
    for (const signal of /** @type {const} */ (["SIGTERM", "SIGHUP"])) {
      process.on(signal, () => {
        if (this.#child) {
          this.#end(CLOSED, signal);
          return;
        }
        this.#record(null, signal, CLOSED);
        process.exit(128);
      });
    }
    // Ctrl+C reaches the command as well, which shares the terminal's process group: the runner stays to record its end.
    process.on("SIGINT", () => {
      if (this.#child || !requestedStop()) return;
      this.#record(null, "SIGINT");
      process.exit(130);
    });
  }

  async waitForGate() {
    const deadline = Date.now() + LIMITS.gate;
    while (!existsSync(file("gate"))) {
      if (Date.now() >= deadline) throw new Error("Timed out waiting for start signal");
      await delay(GATE_POLL_MS);
    }
    // The user's prefix stays out of the task's record, which is kept for two weeks.
    const signal = /** @type {import("./records/record.ts").StartSignal | undefined} */ (readRecord("gate"));
    unlinkSync(file("gate"));
    if (
      signal !== undefined &&
      (!Array.isArray(signal?.args) ||
        !signal.args.every((arg) => typeof arg === "string") ||
        (signal.prefix !== undefined && typeof signal.prefix !== "string"))
    )
      throw new Error("invalid start signal");
    return signal;
  }

  start(/** @type {Awaited<ReturnType<Run["waitForGate"]>>} */ launch) {
    if (requestedStop()) {
      this.#record(null, null);
      process.exit(0);
    }
    this.#startedAt = new Date().toISOString();
    const { shell, command, cwd } = this.#meta;
    const env = this.#environment();
    const script = launch?.prefix ? `${launch.prefix}\n${command}` : command;
    this.#child = spawn(shell, [...(launch?.args ?? ["-lc"]), script], { cwd, env, stdio: "inherit" });
    const owner = this.#watchOwner()?.unref();
    this.#enforceTimeout()?.unref();
    this.#child.once("error", (error) => {
      this.#record(null, null, error.message);
      process.exitCode = 1;
    });
    this.#child.once("close", (code, signal) => {
      clearInterval(owner);
      this.#record(code, signal);
      process.exitCode = code ?? (signal ? 128 : 1);
      if (!this.#ending) this.#endGroup();
    });
  }

  /**
   * What tmux took from Pi, with what Pi knew about its session when the task started: its own variables name another
   * session when an agent's shell started that Pi.
   */
  #environment() {
    const env = /** @type {NodeJS.ProcessEnv} */ ({
      ...process.env,
      PAGER: "cat",
      GIT_PAGER: "cat",
      MANPAGER: "cat",
      SYSTEMD_PAGER: "cat",
    });
    for (const name of SESSION_VARIABLES) {
      const value = this.#meta.sessionEnv?.[name];
      if (typeof value === "string") env[name] = value;
      else delete env[name];
    }
    return env;
  }

  /** A Pi that was killed stops no task: its tasks end with it all the same, as they do when it quits. */
  #watchOwner() {
    const pid = pidOf(this.#meta.ownerInstanceId);
    if (pid === undefined) return undefined;
    const timer = setInterval(() => {
      if (isAlive(pid)) return;
      clearInterval(timer);
      this.#end(OWNER_GONE);
    }, LIMITS.owner);
    return timer;
  }

  /** Pi's own timer goes with the session that started the task, and a hung command then ran on until Pi quit. */
  #enforceTimeout() {
    const { timeoutSeconds } = this.#meta;
    if (!timeoutSeconds || timeoutSeconds <= 0) return undefined;
    return setTimeout(
      () => {
        if (this.#recorded || existsSync(file("result"))) return;
        record("stop", { reason: "timed_out", requestedAt: new Date().toISOString() });
        this.#end(undefined);
      },
      timeoutSeconds * 1_000 + LIMITS.timeout,
    );
  }

  /** The timer keeps the runner alive when the command goes at once: what that left in the background ends too. */
  #end(/** @type {string | undefined} */ reason, /** @type {NodeJS.Signals} */ signal = "SIGTERM") {
    if (this.#ending) return;
    this.#ending = true;
    this.#record(null, signal, reason);
    if (this.#child && !this.#child.killed) this.#child.kill(signal);
    setTimeout(() => this.#endGroup(), LIMITS.group);
  }

  /** tmux made this runner the leader of its process group: this ends the runner last. Detached groups are not ours. */
  #endGroup() {
    try {
      process.kill(-process.pid, "SIGKILL");
    } catch {
      process.exit(process.exitCode ?? 128);
    }
  }

  #record(
    /** @type {number | null} */ exitCode,
    /** @type {NodeJS.Signals | null} */ signal,
    /** @type {string | undefined} */ problem = undefined,
  ) {
    if (this.#recorded || existsSync(file("result"))) return;
    this.#recorded = true;
    const stop = requestedStop();
    const result = {
      schemaVersion: SCHEMA_VERSION,
      taskId: this.#meta.taskId,
      status: stop ? stoppedStatus(stop) : this.#status(exitCode, problem),
      exitCode,
      signal,
      startedAt: this.#startedAt,
      endedAt: new Date().toISOString(),
      reason: stop ?? problem,
    };
    record("result", result);
  }

  #status(/** @type {number | null} */ exitCode, /** @type {string | undefined} */ problem) {
    if (problem === CLOSED || problem === OWNER_GONE) return "interrupted";
    return exitCode === 0 ? "completed" : "failed";
  }
}

let run;
try {
  run = new Run(readMeta());
} catch (error) {
  console.error(`pi-background-task runner: cannot read ${file("meta")}: ${messageOf(error)}`);
  process.exit(1);
}
run.handleSignals();
run.start(await run.waitForGate());
