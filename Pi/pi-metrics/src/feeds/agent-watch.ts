import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ENTRY } from "../contract/entries.ts";
import type { MetricsEngine } from "../engine/engine.ts";
import type { SessionWriter } from "../engine/session-writer.ts";

const RUNS_MS = 3000;
const SESSIONS_MS = 2000;

/** Looks again and again until there is nothing more to see. */
class Poller {
  readonly #everyMs: number;
  readonly #look: () => boolean;
  #timer: ReturnType<typeof setInterval> | undefined;

  /** `look` tells whether to go on. */
  constructor(everyMs: number, look: () => boolean) {
    this.#everyMs = everyMs;
    this.#look = look;
  }

  start(): void {
    this.#timer ??= setInterval(() => {
      if (!this.#look()) this.stop();
    }, this.#everyMs).unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}

interface WatchOptions {
  readonly engine: MetricsEngine;
  readonly writer: SessionWriter;
  context(): ExtensionContext | undefined;
  /** Whether an activity runs, whose commands can start other runs. */
  working(): boolean;
  /** Whether somebody looks at the agents' sessions, which are long to read. */
  watched(): boolean;
  /** A run or an agent has news. */
  changed(): void;
}

/** Looks for news of agents that leave them in files: other Pis that commands started, and sessions of agents. */
export class AgentWatch {
  readonly #options: WatchOptions;
  readonly #runs = new Poller(RUNS_MS, () => {
    this.readRuns();
    const { engine, working } = this.#options;
    return working() || engine.session.linked.running;
  });
  readonly #sessions = new Poller(SESSIONS_MS, () => {
    const { engine, watched } = this.#options;
    const look = watched() && engine.session.agents.sessions.size > 0;
    if (look) void engine.readChildSessions();
    return look;
  });

  constructor(options: WatchOptions) {
    this.#options = options;
  }

  /** After the session was read, whose runs can have ended without it. */
  start(): void {
    this.#saveRuns();
    if (this.#options.engine.session.linked.running) this.#runs.start();
  }

  /** A tool can start other runs. */
  toolStarted(): void {
    this.#runs.start();
  }

  /** An agent was reported, or a dashboard was opened. */
  watchSessions(): void {
    this.#sessions.start();
  }

  readRuns(): void {
    if (!this.#options.engine.readLinkedRuns()) return;
    this.#saveRuns();
    this.#options.changed();
  }

  stop(): void {
    this.#runs.stop();
    this.#sessions.stop();
  }

  #saveRuns(): void {
    const { engine, writer, context } = this.#options;
    const ctx = context();
    if (ctx) engine.session.linked.saveFinished((run) => writer.save(ENTRY.linked, run, ctx));
  }
}
