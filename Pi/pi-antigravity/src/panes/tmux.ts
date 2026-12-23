import type { Exec } from "../kit/rex/client.ts";
import type { AgyScreen, AgyView } from "./views.ts";

const TIMEOUT_MS = 10_000;
const PREFIX = "pi-agy-";

/** One view of one conversation in a tmux session, which panes attach to only to look at it. */
export class TmuxView implements AgyScreen {
  readonly #exec: Exec;
  readonly #name: string;

  constructor(exec: Exec, { key }: AgyView, conversationId: string) {
    this.#exec = exec;
    this.#name = `${PREFIX}${key}-${conversationId.replace(/[^\w-]/g, "").slice(0, 40)}`;
  }

  /** The session ends with the last pane that shows it, also when the user closes that, or Pi has crashed. */
  get attachCommand(): string[] {
    const attach = ["tmux", "attach-session", "-r", "-t", this.#target];
    return [...attach, ";", "set-option", "destroy-unattached", "on"];
  }

  /** Whether another Pi shows it already. */
  exists(): Promise<boolean> {
    return this.#run("has-session", "-t", this.#target);
  }

  /** Starts agy in it; false without tmux. */
  start(command: readonly string[], cwd: string): Promise<boolean> {
    return this.#run("new-session", "-d", "-s", this.#name, "-x", "200", "-y", "50", "-c", cwd, ...command);
  }

  end(): Promise<boolean> {
    return this.#run("kill-session", "-t", this.#target);
  }

  async read(): Promise<string> {
    return (await this.#tmux(["capture-pane", "-p", "-t", this.#pane]))?.stdout ?? "";
  }

  type(text: string): Promise<boolean> {
    return this.#run("send-keys", "-t", this.#pane, "-l", text);
  }

  enter(): Promise<boolean> {
    return this.#run("send-keys", "-t", this.#pane, "Enter");
  }

  /** Exactly this name: without the sign every session whose name begins with it would match. */
  get #target(): string {
    return `=${this.#name}`;
  }

  get #pane(): string {
    return `${this.#target}:`;
  }

  async #run(...args: string[]): Promise<boolean> {
    return (await this.#tmux(args))?.code === 0;
  }

  #tmux(args: string[]): Promise<Awaited<ReturnType<Exec>> | undefined> {
    return this.#exec("tmux", args, { timeout: TIMEOUT_MS }).catch(() => undefined);
  }
}
