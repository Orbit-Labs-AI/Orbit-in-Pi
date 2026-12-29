import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  agyAppDataDir,
  agyMetricsSidecarScript,
  agySidecarRegisterLoader,
  agySwarmSidecarScript,
} from "../agy/files.ts";
import { JobQueue } from "../kit/process-state.ts";
import { nodeProgram } from "../kit/programs.ts";
import { endChild } from "../system/processes.ts";
import { within } from "../system/timer.ts";

export type PageKey = "swarm-web" | "metrics";

interface PageProgram {
  readonly script: string;
  readonly env: Readonly<Record<string, string>>;
}

const START_MS = 8_000;
const LISTENING = /listening on\s+(?:127\.0\.0\.1|localhost):(\d+)/i;
const MAX_OUTPUT = 4_096;

/** The programs AGY brings for its web pages, for the account whose data they show. */
const PROGRAMS: Readonly<Record<PageKey, (appDataDir: string) => PageProgram>> = {
  "swarm-web": (appDataDir) => ({
    // An account's own data folder has AGY's built-in plugins only once agy has run in it.
    script:
      [appDataDir, agyAppDataDir()].map(agySwarmSidecarScript).find(existsSync) ?? agySwarmSidecarScript(appDataDir),
    env: {
      ANTIGRAVITY_SIDECAR_APP_DATA_DIR: appDataDir,
      SWARM_OVERVIEW: "true",
      SWARM_GRAPH_TAB: "true",
      SWARM_RAW_TAB: "true",
    },
  }),
  metrics: (appDataDir) => ({
    script: agyMetricsSidecarScript(),
    env: { ANTIGRAVITY_EXECUTABLE_DATA_DIR: appDataDir },
  }),
};

/** A web page of AGY's, served on this machine by a program of its own. */
class Page {
  readonly #child: ChildProcess;
  readonly #token: string;
  readonly #port: Promise<number | undefined>;
  #output = "";
  #listening: number | undefined;

  constructor(loader: string, { script, env }: PageProgram) {
    // A token of its own: without one, any page or program that finds the port could write into conversations.
    this.#token = randomBytes(24).toString("base64url");
    const { ANTIGRAVITY_CONVERSATION_ID: _pinned, ...inherited } = process.env;
    this.#child = spawn(nodeProgram(), ["--import", loader, script], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...inherited,
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:0",
        ANTIGRAVITY_CSRF_TOKEN: "local",
        ANTIGRAVITY_SIDECAR_WEB_PORT: "0",
        ...env,
        ANTIGRAVITY_SIDECAR_UI_TOKEN: this.#token,
      },
    });
    this.#port = new Promise((resolve) => {
      for (const stream of [this.#child.stdout, this.#child.stderr])
        stream?.setEncoding("utf8").on("data", (chunk: string) => {
          this.#output = `${this.#output}${chunk}`.slice(-MAX_OUTPUT);
          this.#listening ??= Number(LISTENING.exec(this.#output)?.[1]) || undefined;
          if (this.#listening) resolve(this.#listening);
        });
      this.#child.on("error", (error) => {
        this.#output += error.message;
        resolve(undefined);
      });
      this.#child.on("exit", () => resolve(undefined));
    });
  }

  get isRunning(): boolean {
    return this.#child.exitCode === null && this.#child.signalCode === null && this.#child.pid !== undefined;
  }

  get about(): string {
    return `pid=${this.#child.pid}, port=${this.#listening}`;
  }

  async address(conversationId: string): Promise<string> {
    const port = await within(START_MS, this.#port);
    if (!port || !this.isRunning) {
      const why = this.#output.trim().slice(-500) || "it did not say on which port it listens";
      this.end();
      throw new Error(why);
    }
    const query = new URLSearchParams({ token: this.#token, ...(conversationId ? { conversationId } : {}) });
    return `http://127.0.0.1:${port}/?${query}`;
  }

  end(): void {
    void endChild(this.#child);
  }
}

/** The web pages that are open, one of each kind. They serve one account, and go with the session that opened them. */
export class Pages {
  readonly #pages = new Map<PageKey, { readonly page: Page; readonly serves: string }>();
  readonly #queue = new JobQueue();

  /** The address of a page for a conversation; its program is started when it does not run, unless the signal has aborted. */
  open(key: PageKey, appDataDir: string, conversationId: string, signal: AbortSignal): Promise<string> {
    return this.#queue.run(async () => {
      signal.throwIfAborted();
      const program = PROGRAMS[key](appDataDir);
      const loader = agySidecarRegisterLoader();
      const missing = [loader, program.script].find((file) => !existsSync(file));
      if (missing) throw new Error(`AGY has no ${missing}`);
      const known = this.#pages.get(key);
      const serves = JSON.stringify(program);
      if (known?.page.isRunning && known.serves === serves) return known.page.address(conversationId);
      known?.page.end();
      const page = new Page(loader, program);
      this.#pages.set(key, { page, serves });
      return page.address(conversationId);
    });
  }

  get running(): string[] {
    return [...this.#pages].flatMap(([key, { page }]) => (page.isRunning ? [`${key} (${page.about})`] : []));
  }

  close(isMeant: (key: PageKey) => boolean): void {
    for (const [key, { page }] of this.#pages) {
      if (!isMeant(key)) continue;
      page.end();
      this.#pages.delete(key);
    }
  }
}
