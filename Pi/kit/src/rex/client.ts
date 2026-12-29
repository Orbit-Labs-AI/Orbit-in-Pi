import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isRecord, type JsonRecord } from "../json.ts";
import {
  isSessionView,
  presentBlocks,
  type PaneRole,
  type PaneSize,
  type Placement,
  type Resize,
  type SessionView,
} from "./layout.ts";
import { registry, type PaneMark } from "./registry.ts";

const TIMEOUT_MS = 10_000;
/** Pi closes its panes while Rex stops. A call without this would start a second server, which takes over the sessions. */
const NO_SERVER = "--autostart=false";
const TERMINAL = "com.superlogical.terminal.shell";
/** On case-insensitive disks Rex.app/Contents/MacOS/rex is the GUI, not the CLI. */
const MAC_CLI = join(
  homedir(),
  "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
);

export type Exec = ExtensionAPI["exec"];
type Environment = Readonly<Record<string, string | undefined>>;

/** A program in a pane of its own; the pane goes when the program ends. */
export interface PaneProgram {
  readonly label: string;
  readonly role?: PaneRole;
  readonly mark?: PaneMark | undefined;
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | null>>;
  readonly focus?: boolean;
  /** Starts it with what the user's shell sets up, such as PATH and keys, instead of the bare variables of Rex. */
  readonly inShell?: boolean;
}

interface RexOptions {
  readonly exec: Exec;
  readonly block: string;
  readonly binary?: string;
  readonly timeoutMs?: number;
}

function parsed(output: string, what: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(`rex ${what} returned no JSON.`);
  }
}

const notInstalled = (text: string): boolean => /\bENOENT\b|command not found/i.test(text);
const isGone = (error: unknown): boolean =>
  error instanceof Error && /block target "[^"]*" not found/.test(error.message);

export class RexClient {
  readonly block: string;
  readonly #exec: Exec;
  readonly #timeoutMs: number;
  #binary: string;

  constructor({ exec, block, binary = "rex", timeoutMs = TIMEOUT_MS }: RexOptions) {
    this.#exec = exec;
    this.block = block;
    this.#binary = binary;
    this.#timeoutMs = timeoutMs;
  }

  static fromEnvironment(exec: Exec, env: Environment = process.env): RexClient | undefined {
    const block = env.REX_BLOCK?.trim();
    if (!block?.startsWith("block:")) return undefined;
    return new RexClient({ exec, block, ...(env.REX_BIN?.trim() ? { binary: env.REX_BIN.trim() } : {}) });
  }

  /** Whether a block is a pane this package may close or focus: never the one Pi runs in. */
  owns(block: string | null | undefined): block is string {
    return this.other(block) && registry().blocks.has(block);
  }

  other(block: unknown): block is string {
    return typeof block === "string" && /^block:./.test(block) && block !== this.block;
  }

  /** Does Rex still recognize the block named by the environment? */
  async current(): Promise<boolean> {
    return (await this.#whoami())?.block_id === this.block;
  }

  /** Whether the server this Pi was started in has ended: none answers, or one that began after this Pi. */
  async hasEnded(): Promise<boolean> {
    const who = await this.#whoami();
    return !who || Date.parse(String(who.started_at)) > performance.timeOrigin;
  }

  async run(args: readonly string[]): Promise<string> {
    let result = await this.#attempt(args);
    if (result.missing && this.#binary === "rex" && existsSync(MAC_CLI)) {
      this.#binary = MAC_CLI;
      result = await this.#attempt(args);
    }
    if (result.error) throw new Error(`rex ${args.slice(0, 3).join(" ")}: ${result.error}`);
    return result.output;
  }

  async call(method: string, params: object): Promise<unknown> {
    return parsed(await this.run(["api", "call", "-s", this.block, method, JSON.stringify(params)]), method);
  }

  async view(): Promise<SessionView> {
    const view = await this.call("session.view", {});
    if (!isSessionView(view) || !presentBlocks(view).has(this.block))
      throw new Error("Invalid Rex session.view: missing layout or Pi pane.");
    return view;
  }

  async size(block = this.block): Promise<PaneSize> {
    const size = parsed(await this.run(["block", "call", "-b", block, "size"]), "size");
    return isRecord(size) ? (size as PaneSize) : {};
  }

  async open(
    { anchor, ...place }: Placement,
    { label, command, cwd, env = {}, focus = false, inShell = false }: PaneProgram,
  ): Promise<string> {
    const created = await this.call("session.new_split", {
      anchor_id: anchor,
      ...place,
      focus,
      layout: {
        block: {
          flavor: TERMINAL,
          label,
          options: {
            // Rex would start even a bare program through /usr/bin/login and a shell of its own.
            ...(inShell ? { interactive: true } : { shell: "none", login: false }),
            command,
            ...(cwd ? { cwd } : {}),
            env,
            exit: { on_completion: true, quick_exit_threshold_ms: 0 },
          },
        },
      },
    });
    const block = isRecord(created) && Array.isArray(created.block_ids) ? created.block_ids[0] : undefined;
    if (!this.other(block)) throw new Error("Rex opened no pane.");
    return block;
  }

  async resize(resize: Resize): Promise<void> {
    await this.call("session.resize_pane", resize);
  }

  /** False when there is no such pane any more, or it is not ours to touch. */
  close(block: string | undefined): Promise<boolean> {
    return this.#touch("close", block);
  }

  focus(block: string | undefined): Promise<boolean> {
    return this.#touch("focus", block);
  }

  /** A Rex that does not answer says nothing about the pane: only its word makes this false for one of ours. */
  async exists(block: string | undefined): Promise<boolean> {
    if (!this.owns(block)) return false;
    return this.run(["block", "inspect", block]).then(
      () => true,
      (error: unknown) => !isGone(error),
    );
  }

  async #whoami(): Promise<JsonRecord | undefined> {
    try {
      const who = parsed(await this.run(["whoami", "--json"]), "whoami");
      return isRecord(who) ? who : undefined;
    } catch {
      return undefined;
    }
  }

  async #touch(verb: string, block: string | undefined): Promise<boolean> {
    if (!this.owns(block)) return false;
    return this.run(["block", verb, block]).then(
      () => true,
      () => false,
    );
  }

  async #attempt(args: readonly string[]): Promise<{ output: string; error?: string; missing?: boolean }> {
    try {
      const options = { timeout: this.#timeoutMs };
      const { code, stdout, stderr, killed } = await this.#exec(this.#binary, [NO_SERVER, ...args], options);
      if (code === 0 && !killed) return { output: stdout };
      const said = (stderr || stdout).trim();
      const error = killed ? "it did not answer" : said || `exit ${code}`;
      return { output: "", error, missing: code === 127 || (!killed && notInstalled(said)) };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { output: "", error: text, missing: notInstalled(text) };
    }
  }
}
