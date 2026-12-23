import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MetricsEngine } from "../engine/engine.ts";
import { sweepRuns } from "../linked/linked-runs.ts";
import { ParentClaim, ParentReport, type RunState, type Spending } from "../linked/parent-report.ts";

/** Tells the session whose command started this Pi, such as `pi -p`, what this one spends. */
export class ParentReporter {
  readonly #engine: MetricsEngine;
  readonly #agentDir: string;
  #claim: ParentClaim | undefined;
  #report: ParentReport | undefined;

  constructor(engine: MetricsEngine, agentDir: string) {
    this.#engine = engine;
    this.#agentDir = agentDir;
  }

  async start({ sessionManager, mode }: ExtensionContext): Promise<void> {
    const childSessionId = sessionManager.getSessionId();
    this.#claim = ParentClaim.take(childSessionId);
    if (!this.#claim) return;
    const { parentSessionId } = this.#claim;
    sweepRuns(this.#agentDir);
    // The history of a continued session includes the sessions of its agents.
    await this.#engine.session.agents.sessions.read("snapshot");
    this.#report = new ParentReport({
      agentDir: this.#agentDir,
      parentSessionId,
      childSessionId,
      childSessionFile: sessionManager.getSessionFile() ?? null,
      mode,
      history: this.#spent,
    });
  }

  /** Something the parent should know at once. */
  update(ctx: ExtensionContext): void {
    this.#report?.update(this.#state(ctx, "running"));
  }

  /** The same at most once a second. */
  updateWhenDue(ctx: ExtensionContext): void {
    if (this.#report?.due()) this.update(ctx);
  }

  async end(ctx: ExtensionContext): Promise<void> {
    if (!this.#report) return;
    const { requests, agents } = this.#engine.session;
    if (agents.sessions.size) await agents.sessions.read("snapshot");
    const stop = requests.latest?.stopReason;
    this.#report.end(this.#state(ctx, stop === "error" ? stop : stop === "aborted" ? "interrupted" : "complete"));
    this.release();
  }

  release(): void {
    this.#claim?.release();
    this.#claim = undefined;
  }

  get #spent(): Spending {
    return { requests: this.#engine.session.requests.count, tokens: this.#engine.grandTotals };
  }

  #state({ model }: ExtensionContext, status: RunState["status"]): RunState {
    return { ...this.#spent, provider: model?.provider ?? null, model: model?.id ?? null, status };
  }
}
