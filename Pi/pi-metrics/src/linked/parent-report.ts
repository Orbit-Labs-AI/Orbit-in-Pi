import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { writeJsonAtomic } from "../kit/json.ts";
import { isIdentifier } from "../kit/metrics/observation.ts";
import { emptyTotals, hasUsage, type Totals } from "../usage/totals.ts";
import { runsOf, type LinkedRun } from "./linked-runs.ts";

const INTERVAL_MS = 1000;
/** The parent this process, or the one that started it, reports to already. */
const CLAIM = "PI_METRICS_PARENT";

type Environment = Record<string, string | undefined>;

/**
 * The session whose command started this Pi, from the variables Pi gives a command. Only one run reports to it: agents
 * that a run starts through an extension inherit its environment, and what they spend is part of its totals already.
 */
export class ParentClaim {
  readonly parentSessionId: string;
  readonly #env: Environment;

  private constructor(parentSessionId: string, env: Environment) {
    this.parentSessionId = parentSessionId;
    this.#env = env;
    env[CLAIM] = parentSessionId;
  }

  static take(ownSessionId: string, env: Environment = process.env): ParentClaim | undefined {
    const parent = env.PI_SESSION_ID?.trim();
    const free = isIdentifier(parent) && parent !== ownSessionId && parent !== env[CLAIM];
    return free ? new ParentClaim(parent, env) : undefined;
  }

  release(): void {
    if (this.#env[CLAIM] === this.parentSessionId) delete this.#env[CLAIM];
  }
}

export interface Spending {
  readonly requests: number;
  readonly tokens: Totals;
}

export interface RunState extends Spending, Pick<LinkedRun, "provider" | "model" | "status"> {}

interface ReportOptions {
  readonly agentDir: string;
  readonly parentSessionId: string;
  readonly childSessionId: string;
  readonly childSessionFile: string | null;
  readonly mode: string;
  /** What the session held before this run, which can continue or fork one. */
  readonly history: Spending;
}

function spentSince(now: Totals, before: Totals): Totals {
  const spent: Totals = emptyTotals();
  for (const key of Object.keys(spent) as (keyof typeof spent)[])
    spent[key] = Math.max(0, (now[key] ?? 0) - (before[key] ?? 0));
  const equivalentCost = Math.max(0, (now.equivalentCost ?? 0) - (before.equivalentCost ?? 0));
  return equivalentCost ? { ...spent, equivalentCost } : spent;
}

/** This Pi's record in the folder of the session that started it. Runs that work at the same time have a file each. */
export class ParentReport {
  readonly #options: ReportOptions;
  readonly #file: string;
  readonly #runId = randomBytes(16).toString("hex");
  readonly #startedAt = new Date().toISOString();
  #requests = 0;
  #writtenAt = 0;
  #ended = false;

  constructor(options: ReportOptions) {
    this.#options = options;
    this.#file = join(runsOf(options.agentDir, options.parentSessionId), `${this.#runId}.json`);
  }

  /** Whether the last record is old enough for a new one while the run works. */
  due(now = Date.now()): boolean {
    return !this.#ended && now - this.#writtenAt >= INTERVAL_MS;
  }

  update(state: RunState, now = Date.now()): void {
    if (!this.#ended) this.#write(state, now, { pid: process.pid, host: hostname() });
  }

  /** The last record. A run that did nothing leaves none. */
  end(state: RunState, now = Date.now()): void {
    if (this.#ended) return;
    const { requests, tokens } = this.#spent(state);
    if (this.#writtenAt || requests || hasUsage(tokens)) this.#write(state, now);
    this.#ended = true;
  }

  #spent({ requests, tokens }: Spending): Spending {
    const { history } = this.#options;
    // After /tree the branch can have fewer requests than the run made.
    this.#requests = Math.max(this.#requests, requests - history.requests);
    return { requests: this.#requests, tokens: spentSince(tokens, history.tokens) };
  }

  #write(state: RunState, now: number, writer: object = {}): void {
    const { parentSessionId, childSessionId, childSessionFile, mode } = this.#options;
    const { provider, model, status } = state;
    const run: LinkedRun = {
      runId: this.#runId,
      schema: 1,
      parentSessionId,
      childSessionId,
      childSessionFile,
      mode: isIdentifier(mode) ? mode : "print",
      startedAt: this.#startedAt,
      provider: isIdentifier(provider) ? provider : null,
      model: isIdentifier(model) ? model : null,
      ...this.#spent(state),
      status,
      updatedAt: new Date(now).toISOString(),
    };
    try {
      writeJsonAtomic(this.#file, { ...run, ...writer });
      this.#writtenAt = now;
    } catch {
      // The parent keeps the last record it read.
    }
  }
}
