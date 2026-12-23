import { basename, join } from "node:path";
import type { ExecResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "./identity.ts";
import { errorMessage, plainLine } from "./kit/text.ts";
import type { Settings } from "./settings.ts";

/** The command line program of this package is the only part that talks to macOS. */
const PROGRAM = join(IDENTITY.root, "pi_notify.py");
/** It ends by itself: banner, sound and dialog have ten seconds each, a dialog also the time it stays open. */
const PATIENCE_MS = 35_000;
const MAX_OUTPUT_BYTES = 8_192;
const MAX_PROBLEM = 500;

interface Result {
  readonly action: "desktop" | "sound" | "bell" | "none" | "cancelled";
  readonly problem?: string;
}

type Place = Pick<ExtensionContext, "cwd" | "mode" | "signal">;

/** Pi waits for the user: not after they stopped a run, not in a subagent, and only where someone sits before Pi. */
export function waitsForUser(aborted: boolean, ctx: ExtensionContext, env: NodeJS.ProcessEnv = process.env): boolean {
  // Whoever starts a subagent in a process of its own marks it with this.
  const { PI_SUBAGENT_CHILD: child } = env;
  return ctx.hasUI && ["tui", "rpc"].includes(ctx.mode) && !aborted && !ctx.signal?.aborted && child !== "1";
}

export class Alert {
  readonly #exec: ExtensionAPI["exec"];
  readonly #settings: Settings;
  readonly #ring: () => void;
  #session = new AbortController();

  constructor(exec: ExtensionAPI["exec"], settings: Settings, ring = (): void => void process.stdout.write("\u0007")) {
    this.#exec = exec;
    this.#settings = settings;
    this.#ring = ring;
  }

  stop(): void {
    this.#session.abort();
    this.#session = new AbortController();
  }

  async send(message: string, { cwd, mode, signal: turn }: Place): Promise<Result> {
    const signal = turn ? AbortSignal.any([turn, this.#session.signal]) : this.#session.signal;
    if (signal.aborted) return { action: "cancelled" };
    const bell = mode === "tui" && this.#settings.get("alert.bell");
    let problem: string | undefined;
    if (bell) {
      try {
        this.#ring();
      } catch {
        problem = "The terminal bell failed.";
      }
    }
    const options = this.#options();
    if (!options.length) return { action: bell ? "bell" : "none", problem };
    const action = this.#settings.get("alert.mode") === "silent" ? "sound" : "desktop";
    const words = [PROGRAM, ...options, `--title=Pi · ${basename(cwd) || cwd}`, "--", message];
    const patience = PATIENCE_MS + this.#settings.get("dialog.seconds") * 1000;
    try {
      const result = await this.#exec("python3", words, { timeout: patience, maxBuffer: MAX_OUTPUT_BYTES, signal });
      if (result.code !== 0 || result.killed) problem = problemIn(result);
    } catch (error) {
      problem = plainLine(errorMessage(error)).slice(0, MAX_PROBLEM) || "Could not start pi_notify.py.";
    }
    return signal.aborted ? { action: "cancelled" } : { action, problem };
  }

  #options(): string[] {
    const mode = this.#settings.get("alert.mode");
    const sound = this.#settings.get("alert.sound");
    if (mode === "silent" && sound === "none") return [];
    const dialog = mode === "dialog" || mode === "both";
    const seconds = dialog ? ["--timeout", String(this.#settings.get("dialog.seconds"))] : [];
    return ["--mode", mode, ...seconds, ...(sound === "none" ? [] : ["--sound", sound])];
  }
}

function problemIn({ stderr, code, killed }: ExecResult): string {
  if (stderr.includes("spawn python3 ENOENT")) return "python3 was not found on PATH.";
  if (killed) return "macOS did not answer in time.";
  const said = plainLine(stderr.replaceAll("pi-notify: error: ", "")).trim();
  return said.slice(0, MAX_PROBLEM) || `pi_notify.py ended with code ${code}.`;
}
