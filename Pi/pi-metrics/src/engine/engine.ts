import type { Usage } from "@earendil-works/pi-ai";
import type {
  BeforeAgentStartEvent,
  ExtensionAPI,
  ExtensionContext,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  ToolExecutionUpdateEvent,
} from "@earendil-works/pi-coding-agent";
import type { MainAgent } from "../agents/agents.ts";
import type { ScriptSummary } from "../codemode/script-run.ts";
import type { PromptOptions } from "../context/system-prompt.ts";
import { ENTRY } from "../contract/entries.ts";
import { readQuotaReport } from "../contract/quota-report.ts";
import { isRecord } from "../kit/json.ts";
import { AGENT_EVENT, AGENT_EVENT_V2, type AnyObservation, QUOTA_EVENT } from "../kit/metrics/contract.ts";
import { PiView, sessionsOf } from "../pi-view.ts";
import type { Appearance } from "../protocol/snapshot.ts";
import type { RequestRecord } from "../requests/record.ts";
import type { Measurement } from "../requests/request-meter.ts";
import type { RunRecord } from "../requests/run-record.ts";
import { CreditPool, namedBilling, type BillingKind } from "../usage/billing.ts";
import { PriceCatalog } from "../usage/catalog.ts";
import { chargeFor } from "../usage/cost.ts";
import { sumTotals, type Totals } from "../usage/totals.ts";
import type { Additions, ChangedPart } from "./publisher.ts";
import { SessionMetrics } from "./session-metrics.ts";

type SaveEntry = (type: string, data: unknown) => boolean;

/** What is measured right now, by whoever measures it. */
export interface LiveActivity {
  readonly request: Measurement | undefined;
  readonly run: RunRecord | undefined;
}

/** Hears what changes, by the parts of a dashboard. */
export interface EngineListener {
  changed(parts: readonly ChangedPart[], added?: Additions): void;
  /** The session was read anew. */
  restored(): void;
  /** The running request got further. */
  ticked(): void;
}

/** The metrics of the session Pi is in: read from its entries, and followed as it grows. */
export class MetricsEngine {
  readonly pi: PiView;
  /** Whether Pi could not keep a measurement in this session. */
  recordingFailed = false;
  live: LiveActivity = { request: undefined, run: undefined };
  listener: EngineListener | undefined;
  readonly #agentDir: string;
  #session: SessionMetrics | undefined;
  #catalog: PriceCatalog | undefined;
  #prompt: PromptOptions = { contextFiles: [] };
  #version = 1;
  #working = false;
  #sessionName: string | undefined;
  #gitBranch: string | null = null;
  #appearance: Appearance = "dark";
  #credits = new CreditPool();
  #compactingSince: number | undefined;

  constructor(pi: ExtensionAPI, agentDir: string) {
    this.pi = new PiView(pi);
    this.#agentDir = agentDir;
  }

  /** Changes with everything a view shows. */
  get version(): number {
    return this.#version;
  }

  get session(): SessionMetrics {
    if (!this.#session) throw new Error("Pi Metrics has read no session yet.");
    return this.#session;
  }

  get catalog(): PriceCatalog {
    if (!this.#catalog) throw new Error("Pi Metrics has read no session yet.");
    return this.#catalog;
  }

  get sessionName(): string | undefined {
    return this.#sessionName;
  }

  get gitBranch(): string | null {
    return this.#gitBranch;
  }

  get working(): boolean {
    return this.#working;
  }

  /** How the selected model is paid for. */
  get billing(): BillingKind {
    return this.#credits.kindOf(this.pi.model, this.pi.context?.modelRegistry);
  }

  get mainAgent(): MainAgent {
    return this.session.mainAgent(this.#working, this.live.run);
  }

  /** What the session spent, with the agents Pi's own totals miss. */
  get grandTotals(): Totals {
    return sumTotals(this.session.usage.native, this.session.agents.unattributed);
  }

  restore(ctx: ExtensionContext): void {
    this.pi.attach(ctx);
    this.#catalog = PriceCatalog.of(ctx.modelRegistry);
    this.recordingFailed = false;
    this.#sessionName = ctx.sessionManager.getSessionName();
    const previous = this.#session;
    if (previous?.cursor.sessionId !== ctx.sessionManager.getSessionId()) {
      this.#prompt = { contextFiles: [] };
      this.#credits = new CreditPool();
    }
    const options = {
      pi: this.pi,
      catalog: this.#catalog,
      agentDir: this.#agentDir,
      prompt: this.#prompt,
      changed: (parts: readonly ChangedPart[], added?: Additions) => this.#changed(parts, added),
    };
    this.#session = new SessionMetrics(sessionsOf(ctx), options, previous);
    this.#version++;
    this.listener?.restored();
  }

  sync(ctx: ExtensionContext): void {
    this.pi.attach(ctx);
    this.#followTheme();
    const entries = this.#session?.cursor.next(sessionsOf(ctx));
    if (!entries) {
      this.restore(ctx);
      return;
    }
    for (const entry of entries) this.session.append(entry);
    if (this.session.meter.outdated) this.refreshContext(ctx);
  }

  /** Pi tells nobody of another theme, but it draws its footer again, which comes by here. */
  #followTheme(): void {
    const { appearance } = this.pi;
    if (appearance === this.#appearance) return;
    this.#appearance = appearance;
    this.#changed(["session"]);
  }

  /** Passes over the entry Pi Metrics just appended. */
  passOwnEntry(ctx: ExtensionContext): void {
    const id = this.#session?.cursor.passOwn(sessionsOf(ctx));
    if (id) this.session.usage.pass(id);
  }

  /** Asks Pi how full the context is, which walks the whole session. */
  refreshContext(ctx: ExtensionContext): void {
    this.pi.attach(ctx);
    this.session.meter.set(this.pi.contextUsage);
    this.session.context.invalidate();
    this.#changed(["context", "model"]);
  }

  refreshName(ctx: ExtensionContext): void {
    this.pi.attach(ctx);
    this.#sessionName = ctx.sessionManager.getSessionName();
    this.#changed(["session"]);
  }

  modelChanged(ctx: ExtensionContext): void {
    this.pi.attach(ctx);
    this.session.usage.forgetReply();
    this.#changed(["model", "context", "agents"]);
  }

  setGitBranch(branch: string | null): void {
    if (this.#gitBranch === branch) return;
    this.#gitBranch = branch;
    this.#changed(["session"]);
  }

  setWorking(working: boolean): void {
    if (this.#working === working) return;
    this.#working = working;
    this.#changed(["session", "agents"]);
  }

  compactionStarted(): void {
    this.#compactingSince = performance.now();
  }

  /** Also when it failed: the user waited all the same. Pi's own entry does not say how long. */
  compactionEnded(save: SaveEntry): void {
    if (this.#compactingSince === undefined) return;
    const ms = Math.round(performance.now() - this.#compactingSince);
    this.#compactingSince = undefined;
    this.session.requests.addCompaction(ms);
    save(ENTRY.trace, { schemaVersion: 2, kind: "compaction", ms });
    this.#changed(["telemetry"]);
  }

  preparePrompt({ systemPrompt, systemPromptOptions }: BeforeAgentStartEvent): void {
    const contextFiles = systemPromptOptions.contextFiles ?? [];
    this.#prompt = { systemPrompt, contextFiles };
    if (this.session.context.prepare(this.#prompt)) this.#changed(["contents"]);
  }

  requestStarted(messages: readonly unknown[], ctx: ExtensionContext): void {
    this.sync(ctx);
    this.session.context.read(messages);
    this.#changed(["context", "contents"]);
  }

  /** What the provider counts of the running request while it answers; false when that is nothing new. */
  observeContext(tokens: number, contextWindow?: number): boolean {
    if (!this.session.meter.observe(tokens, contextWindow)) return false;
    this.session.context.invalidate();
    this.#changed(["context", "model"]);
    return true;
  }

  recordRequest(record: RequestRecord): void {
    this.session.requests.add(record);
    const timing = this.session.timeline.time(record);
    this.#changed(["telemetry", "agents"], timing ? { timings: [timing] } : {});
  }

  recordRun(run: RunRecord): void {
    this.session.requests.addRun(run);
    this.#changed(["telemetry", "session", "agents"]);
  }

  /** The headers of an answer can tell what it is billed to; no other of them is read. */
  providerAnswered(status: number, headers: Readonly<Record<string, string>>, ctx: ExtensionContext): void {
    this.pi.attach(ctx);
    if (this.#credits.observe(status, headers, this.pi.model)) this.#changed(["model"]);
  }

  recordHttpError(status: number): void {
    this.session.addHttpError(status, Date.now());
  }

  receiveReport(value: unknown, save: SaveEntry): void {
    const { agents, cursor } = this.session;
    const { sessionId, branch } = cursor;
    if (agents.observations.receive(value, { sessionId, branch, save })) this.#agentsChanged();
  }

  rejectReport(): void {
    this.session.agents.observations.reject();
    this.#agentsChanged();
  }

  /** Keeps the reports of agents that still run, which a resumed session shows as interrupted. */
  saveRunningReports(save: (type: string, report: AnyObservation) => void): void {
    for (const report of this.session.agents.observations.running)
      save(report.version === 2 ? AGENT_EVENT_V2 : AGENT_EVENT, report);
  }

  receiveQuota(value: unknown, save: SaveEntry): boolean {
    const report = readQuotaReport(value);
    if (report?.sessionId !== this.session.cursor.sessionId || !this.session.quota.observe(report)) return false;
    save(QUOTA_EVENT, report);
    this.#changed(["telemetry"]);
    return true;
  }

  toolStarted({ toolCallId, toolName, parentToolCallId, args }: ToolExecutionStartEvent): void {
    const { codemode } = this.session;
    if (toolName === "codemode") {
      codemode.start(toolCallId, args);
      this.#scriptsChanged();
    } else if (parentToolCallId && codemode.isActive(parentToolCallId)) {
      codemode.startTool(parentToolCallId, toolCallId, toolName, args);
      this.#changed(["scripts"]);
    }
  }

  /** What a tool reports while it runs: a script its calls, any other the agents it started. */
  toolUpdated({ toolCallId, toolName, partialResult }: ToolExecutionUpdateEvent): void {
    const { codemode, agents } = this.session;
    const details = isRecord(partialResult) ? partialResult.details : undefined;
    if (codemode.isActive(toolCallId)) {
      if (codemode.update(toolCallId, details)) this.#changed(["scripts"]);
    } else if (toolName !== "codemode" && agents.tools.progress(toolCallId, toolName, details)) this.#agentsChanged();
  }

  toolEnded({ toolCallId, parentToolCallId, result, isError }: ToolExecutionEndEvent): ScriptSummary | undefined {
    const { codemode } = this.session;
    if (parentToolCallId && codemode.isActive(parentToolCallId)) {
      codemode.endTool(parentToolCallId, toolCallId, result, isError);
      this.#changed(["scripts"]);
      return undefined;
    }
    const summary = codemode.finish(toolCallId, result, isError);
    if (summary) this.#scriptsChanged();
    return summary;
  }

  /** The result of a tool a codemode script called, which Pi keeps nowhere: its agents are saved by themselves. */
  nestedToolEnded(toolCallId: string, toolName: string, result: unknown, isError: boolean, save: SaveEntry): void {
    const { details, usage } = (isRecord(result) ? result : {}) as { details?: unknown; usage?: Usage };
    const totals = usage && chargeFor(usage, namedBilling(details), this.catalog).totals;
    const { session } = this;
    if (!session.finishTool({ entryId: null, toolCallId, toolName, details, totals, isError })) return;
    const children = session.agents.tools.toStore(toolCallId, toolName);
    if (children) save(ENTRY.children, children);
  }

  async readChildSessions(): Promise<boolean> {
    const changed = await this.session.agents.sessions.read();
    if (changed) this.#agentsChanged();
    return changed;
  }

  readLinkedRuns(): boolean {
    if (!this.session.linked.read()) return false;
    this.#agentsChanged();
    return true;
  }

  #changed(parts: readonly ChangedPart[], added?: Additions): void {
    this.#version++;
    this.listener?.changed(parts, added);
  }

  #agentsChanged(): void {
    this.#changed(["agents", "telemetry"]);
  }

  #scriptsChanged(): void {
    const { agents, codemode } = this.session;
    agents.tools.activeScripts = codemode.activeCount;
    this.#changed(["scripts", "agents"]);
  }
}
