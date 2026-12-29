import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { promisify } from "node:util";
import { orUndefined } from "../async.ts";
import { processState } from "../kit/process-state.ts";
import { findProgram, shellQuote } from "../kit/programs.ts";
import { errorMessage } from "../kit/text.ts";
import { MAX_LOG_BYTES } from "../protocol.mjs";
import { escapeFormat, saveOutput, tmuxWord } from "./quoting.ts";
import { removeDeadSockets, socketPaths } from "./sockets.ts";
import type { Inspection, TaskTerminal, TerminalProgram, TerminalServer } from "./terminal.ts";

const execute = promisify(execFile);
const TIMEOUT_MS = 10_000;

interface ClientOptions {
  readonly input?: string | undefined;
  readonly env?: NodeJS.ProcessEnv;
}

/** tmux's own words for a session that is not there; they differ from command to command. */
const ABSENT =
  /can't find (?:session|window|pane)|no such session|no current target|no server running|error connecting to .*\((?:No such file or directory|Connection refused)\)/;

/** Only tmux itself can say that a session is gone: a timeout or a process limit says nothing about it. */
export function isAbsent(error: unknown): boolean {
  return ABSENT.test(errorMessage(error));
}

function parsePid(output: string): number | undefined {
  const value = output.trim();
  const pid = Number(value);
  return /^[1-9]\d*$/.test(value) && pid > 1 && pid <= 0x7fff_ffff ? pid : undefined;
}

/**
 * The variables a new session takes from the client that opens it: all it has, and without those that an earlier one had.
 * The server would give it its own, from when it was started. Before 3.2 tmux reads no *: there only VIRTUAL_ENV and
 * PATH, which it always takes, are those of now.
 */
function inherited(env: NodeJS.ProcessEnv): string {
  const known = processState(
    "orbit.pi-background-task.variables",
    () => new Set<string>(),
    (value): value is Set<string> => value instanceof Set,
  );
  const gone = [...known].filter((name) => env[name] === undefined);
  for (const name of Object.keys(env)) known.add(name);
  return ["*", "VIRTUAL_ENV", ...gone].join(" ");
}

/** A private tmux server, which starts with its first terminal and ends with its last. */
export class TmuxServer implements TerminalServer {
  readonly name: string;

  readonly #maxLogBytes: number;

  constructor(name: string, maxLogBytes = MAX_LOG_BYTES) {
    this.name = name;
    this.#maxLogBytes = maxLogBytes;
  }

  assertAvailable(): void {
    if (!findProgram("tmux")) throw new Error("tmux is required but was not found in PATH");
  }

  terminal(session: string): TmuxTerminal {
    return new TmuxTerminal(this, session);
  }

  async start({ session, cwd, command, log, env }: TerminalProgram): Promise<number | undefined> {
    const inherit = ["set-option", "-g", "update-environment", inherited(env)];
    // The program as words of its own, not as one string for the user's shell: fish reads POSIX quotes differently.
    const create = ["new-session", "-d", "-P", "-F", "#{pane_pid}\t#{socket_path}", "-s", session];
    const program = ["-c", tmuxWord(escapeFormat(cwd)), ...command.map(tmuxWord)];
    try {
      const words = [...inherit, ";", ...create, ...program, ";", ...this.saving(session, log)];
      const [pid = "", socket = ""] = (await this.run(words, { env })).trim().split("\t");
      if (basename(socket) === this.name) socketPaths().set(this.name, socket);
      return parsePid(pid);
    } catch (error) {
      await orUndefined(this.terminal(session).close());
      throw error;
    }
  }

  saving(session: string, log: string): string[] {
    return ["pipe-pane", "-t", session, saveOutput(log, this.#maxLogBytes)];
  }

  async leaders(): Promise<ReadonlyMap<string, number | undefined>> {
    const panes = await this.check(["list-panes", "-a", "-F", "#{session_name}\t#{pane_pid}"]);
    const leaders = new Map<string, number | undefined>();
    for (const line of panes.trimEnd().split("\n")) {
      const [session, pid] = line.split("\t");
      if (!session || !pid) throw new Error("Invalid list of tmux panes");
      leaders.set(session, leaders.has(session) ? undefined : parsePid(pid));
    }
    return leaders;
  }

  async close(): Promise<void> {
    const socket =
      socketPaths().get(this.name) ??
      (await orUndefined(this.run(["display-message", "-p", "#{socket_path}"])))?.trim();
    try {
      await this.check(["kill-server"]);
    } catch (error) {
      if (!isAbsent(error)) throw error;
    }
    socketPaths().delete(this.name);
    if (socket) await orUndefined(removeDeadSockets(socket, this.name));
  }

  /** A server shutting down can hang up on a client. Repeat only queries and idempotent closes, never input. */
  async check(args: readonly string[]): Promise<string> {
    try {
      return await this.run(args);
    } catch (error) {
      if (!/server exited|lost server/.test(errorMessage(error))) throw error;
      return this.run(args);
    }
  }

  async run(args: readonly string[], { input, env }: ClientOptions = {}): Promise<string> {
    // Not the user's configuration: destroy-unattached in it ended tasks and remain-on-exit kept finished ones.
    const words = ["-f", "/dev/null", "-L", this.name, ...args];
    try {
      const running = execute("tmux", words, { timeout: TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, ...(env && { env }) });
      // tmux can end before it read a long text; without a listener that error ends Pi.
      running.child.stdin?.on("error", () => undefined);
      running.child.stdin?.end(input);
      return (await running).stdout;
    } catch (error) {
      const said = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
      throw new Error(`tmux ${args[0]} failed: ${said || errorMessage(error)}`, { cause: error });
    }
  }
}

class TmuxTerminal implements TaskTerminal {
  readonly #server: TmuxServer;
  readonly #session: string;

  constructor(server: TmuxServer, session: string) {
    this.#server = server;
    this.#session = session;
  }

  get attachCommand(): string {
    return `tmux -L ${shellQuote(this.#server.name)} attach-session -t ${shellQuote(this.#session)}`;
  }

  attachArguments(readOnly: boolean): string[] {
    const flags = readOnly ? ["-f", "read-only"] : [];
    return ["-L", this.#server.name, "attach-session", ...flags, "-t", this.#session];
  }

  async exists(): Promise<boolean> {
    return this.#unlessAbsent(["has-session", "-t", this.#session]);
  }

  /**
   * The text goes through stdin and a tmux buffer: on the command line every user of the machine would see it in ps, a
   * typed password too, and a long one would not fit.
   */
  async send(text: string | undefined, keys: readonly string[]): Promise<void> {
    const buffer = `pi-send-${randomUUID()}`;
    const typed = [
      ["load-buffer", "-b", buffer, "-"],
      // -r keeps line feeds as they are, -d drops the buffer.
      ["paste-buffer", "-d", "-r", "-b", buffer, "-t", this.#session],
    ];
    const commands = [...(text ? typed : []), ...keys.map((key) => ["send-keys", "-t", this.#session, key])];
    const [first, ...others] = commands;
    if (first) await this.#server.run([...first, ...others.flatMap((command) => [";", ...command])], { input: text });
  }

  screen(lines: number): Promise<string> {
    return this.#server.run(["capture-pane", "-p", "-t", this.#session, "-S", `-${lines}`]);
  }

  async leader(inspection?: Inspection): Promise<number | undefined> {
    try {
      if (inspection) {
        const { name } = this.#server;
        const pending = inspection.get(name) ?? this.#server.leaders();
        inspection.set(name, pending);
        const leaders = await pending;
        const pid = leaders.get(this.#session);
        if (pid === undefined && leaders.has(this.#session))
          throw new Error(`Cannot identify the runner of ${this.#session}`);
        return pid;
      }
      return parsePid(await this.#server.check(["list-panes", "-t", this.#session, "-F", "#{pane_pid}"]));
    } catch (error) {
      if (isAbsent(error)) return undefined;
      throw error;
    }
  }

  hideStatusLine(): Promise<boolean> {
    return this.#unlessAbsent(["set-option", "-t", this.#session, "status", "off"]);
  }

  async close(): Promise<void> {
    await this.#unlessAbsent(["kill-session", "-t", this.#session]);
  }

  async save(log: string): Promise<void> {
    await this.#server.check(this.#server.saving(this.#session, log));
  }

  async #unlessAbsent(command: readonly string[]): Promise<boolean> {
    try {
      await this.#server.check(command);
      return true;
    } catch (error) {
      if (isAbsent(error)) return false;
      throw error;
    }
  }
}
