import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { CustomEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { Agents, type MainAgent } from "../agents/agents.ts";
import { isObservationEntry } from "../agents/observation-ledger.ts";
import type { ToolResult } from "../agents/tool-agents.ts";
import { CodemodeTracker } from "../codemode/codemode-tracker.ts";
import { modelTotals, readSummary, type ScriptResult } from "../codemode/script-run.ts";
import { entryTime, preview } from "../content.ts";
import { ContextIndex } from "../context/context-index.ts";
import { ContextMeter } from "../context/context-meter.ts";
import type { PromptOptions } from "../context/system-prompt.ts";
import { ENTRY } from "../contract/entries.ts";
import { QUOTA_EVENT, readQuotaReport } from "../contract/quota-report.ts";
import { TRANSLATOR_USAGE_ENTRY } from "../contract/translator-receipt.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import { LinkedRuns } from "../linked/linked-runs.ts";
import type { PiView, Sessions } from "../pi-view.ts";
import type { SnapshotSection } from "../protocol/delta.ts";
import type { InspectorSection } from "../protocol/inspection.ts";
import type { AgentStatus } from "../protocol/snapshot.ts";
import { QuotaLedger } from "../quota/quota-ledger.ts";
import { RequestLedger } from "../requests/request-ledger.ts";
import type { RunRecord } from "../requests/run-record.ts";
import { StoredRequests } from "../requests/stored-requests.ts";
import { TranslatorLedger } from "../translator/translator-ledger.ts";
import { isPlaceholder } from "../usage/billing.ts";
import { cacheTtlMs } from "../usage/cache-health.ts";
import type { PriceCatalog } from "../usage/catalog.ts";
import type { Charge } from "../usage/cost.ts";
import { systemPreview } from "./entry-sections.ts";
import type { Additions } from "./publisher.ts";
import { SessionCursor } from "./session-cursor.ts";
import { SessionUsage } from "./session-usage.ts";
import { modelKey, Timeline } from "./timeline.ts";

export const SCRIPT_SUMMARY = "codemode_summary";
/** Requests whose injected texts the Inspector still has. */
const MAX_INJECTED = 200;

type MessageEntry = Extract<SessionEntry, { type: "message" }>;
type SummaryEntry = Extract<SessionEntry, { type: "compaction" | "branch_summary" }>;
type ToolMessage = Extract<MessageEntry["message"], { role: "toolResult" }>;

interface SessionOptions {
  readonly pi: PiView;
  readonly catalog: PriceCatalog;
  readonly agentDir: string;
  readonly prompt: PromptOptions;
  changed(sections: readonly SnapshotSection[], added?: Additions): void;
}

const traceOf = (entry: SessionEntry): JsonRecord | undefined =>
  entry.type === "custom" && entry.customType === ENTRY.trace && isRecord(entry.data) ? entry.data : undefined;

/** Everything known of one session. A stored entry and one that was just appended go the same way. */
export class SessionMetrics {
  readonly usage: SessionUsage;
  readonly requests = new RequestLedger();
  readonly timeline = new Timeline();
  readonly meter = new ContextMeter();
  readonly context: ContextIndex;
  readonly codemode: CodemodeTracker;
  readonly agents: Agents;
  readonly linked: LinkedRuns;
  readonly quota = new QuotaLedger();
  readonly translator = new TranslatorLedger();
  readonly cursor: SessionCursor;
  /** What extensions added to the requests of the latest replies, which the session does not have. */
  readonly injections: Map<string, InspectorSection[]>;
  readonly #options: SessionOptions;
  #active: { readonly version: number; readonly count: number } | undefined;
  #restored = false;

  /** `previous` is not kept: it would keep the one before it, and so every state the session ever had. */
  constructor(sessions: Sessions, options: SessionOptions, previous?: SessionMetrics) {
    const { pi, catalog, agentDir, prompt } = options;
    const branch = sessions.getBranch();
    const sessionId = sessions.getSessionId();
    this.#options = options;
    this.cursor = new SessionCursor(sessions, branch);
    this.usage = new SessionUsage(catalog);
    this.context = new ContextIndex(pi, prompt, () => this.meter.usage);
    this.codemode = new CodemodeTracker((entryId) => this.#scriptResult(entryId));
    this.linked = new LinkedRuns(agentDir, sessionId);
    this.agents = new Agents({
      catalog,
      sessionId,
      sessionFile: sessions.getSessionFile(),
      linked: this.linked,
      translator: this.translator,
      previous: previous?.agents.observations,
    });
    this.injections = previous?.cursor.sessionId === sessionId ? previous.injections : new Map();
    this.#restore(sessions.getEntries(), branch);
  }

  /** How many agents run. Only a report changes that, and the footer asks with every frame. */
  get activeAgents(): number {
    const { observations } = this.agents;
    if (this.#active?.version !== observations.version)
      this.#active = { version: observations.version, count: observations.runningCount };
    return this.#active.count;
  }

  /** An entry that was just appended to the branch. */
  append(entry: SessionEntry): void {
    this.#restoreScriptSummary(entry);
    this.#take(entry, true);
    if (this.meter.advance(entry)) {
      this.context.invalidate();
      this.#changed(["context", "model"]);
    }
  }

  addHttpError(status: number, at: number): void {
    this.requests.addError(status);
    const detail = `Provider HTTP ${status} error`;
    const event = this.timeline.addEvent({ kind: "retry_http", label: `HTTP ${status}`, detail, severity: "warn" }, at);
    this.#changed(["telemetry"], { eventsAppend: [event] });
  }

  finishTool(result: ToolResult): boolean {
    const { tools } = this.agents;
    const { toolCallId, toolName, details, totals } = result;
    const changed =
      toolName === "codemode"
        ? tools.finishScript(result, modelTotals(details, this.codemode.summary(toolCallId), totals))
        : tools.finish(result);
    if (changed) this.#changed(["agents", "telemetry"]);
    return changed;
  }

  mainAgent(working: boolean, activity: RunRecord | undefined): MainAgent {
    const { usage, requests, timeline } = this;
    const { model } = this.#options.pi;
    const run = activity ?? requests.latestRun;
    const { latest } = requests;
    return {
      status: mainStatus(working, run, latest?.stopReason),
      provider: model?.provider ?? latest?.provider ?? null,
      model: usage.responseModel ?? model?.id ?? latest?.model ?? null,
      turns: timeline.turns.length,
      requests: requests.count,
      ttftMs: run?.ttftMs ?? latest?.ttftMs ?? null,
      effTps: run?.effectiveTps ?? requests.retainedRate,
      tokens: { ...usage.main },
    };
  }

  #changed(sections: readonly SnapshotSection[], added?: Additions): void {
    if (this.#restored) this.#options.changed(sections, added);
  }

  #restore(entries: readonly SessionEntry[], branch: readonly SessionEntry[]): void {
    const onBranch = this.cursor.branch;
    const replies = branch.filter((entry) => entry.type === "message" && entry.message.role === "assistant");
    const stored = new StoredRequests(new Set(replies.map(({ id }) => id)));
    // A result needs the summary its script left, wherever that stands.
    for (const entry of branch) this.#restoreScriptSummary(entry);
    this.codemode.endReply();
    for (const entry of entries) {
      const own = onBranch.has(entry.id);
      this.#take(entry, own);
      if (own && entry.type === "custom") stored.read(entry);
    }
    this.requests.restore(stored);
    for (const record of stored.records) this.timeline.time(record);
    this.linked.read();
    this.meter.set(this.#options.pi.contextUsage);
    this.#restored = true;
  }

  #restoreScriptSummary(entry: SessionEntry): void {
    if (entry.type === "message") {
      const { message } = entry;
      if (message.role === "assistant" || message.role === "user") this.codemode.endReply();
      else if (message.role === "toolResult" && message.toolName === "codemode")
        this.codemode.noteResult(message.toolCallId, entry.id);
      return;
    }
    const trace = traceOf(entry);
    const summary = trace?.kind === SCRIPT_SUMMARY ? readSummary(trace) : undefined;
    if (summary) this.codemode.restoreSummary(summary);
  }

  /** Usage counts for the whole session, everything else for the active branch. */
  #take(entry: SessionEntry, onBranch: boolean): void {
    const charge = this.usage.add(entry);
    if (charge) this.#changed(["telemetry", "agents"]);
    if (entry.type === "custom") this.#takeCustom(entry, onBranch);
    if (entry.type === "usage" && entry.kind !== "cache_warm" && charge)
      this.agents.tools.report(entry, charge.totals, onBranch);
    if (!onBranch) return;
    this.meter.follow(entry);
    this.context.follow(entry);
    this.#takeOnBranch(entry, charge);
  }

  #takeCustom(entry: CustomEntry, onBranch: boolean): void {
    const { customType, data } = entry;
    const { agents, translator, linked, quota } = this;
    if (isObservationEntry(entry)) agents.observations.restore(entry, onBranch);
    else if (customType === TRANSLATOR_USAGE_ENTRY) translator.read(data);
    else if (customType === ENTRY.delegation) agents.restoreDelegation(entry, onBranch);
    else if (customType === ENTRY.linked) linked.restore(data);
    else if (customType === ENTRY.children && onBranch) agents.tools.restoreChildren(data);
    else if (customType === QUOTA_EVENT) {
      const report = readQuotaReport(data);
      if (report?.sessionId === this.cursor.sessionId) quota.observe(report);
      return;
    } else return;
    this.#changed(["agents", "telemetry"]);
  }

  #takeOnBranch(entry: SessionEntry, charge: Charge | undefined): void {
    const at = entryTime(entry);
    switch (entry.type) {
      case "message":
        this.#takeMessage(entry, at, charge);
        break;
      case "compaction":
      case "branch_summary":
        this.#takeSummary(entry, at, charge);
        break;
      case "usage":
        if (entry.kind === "cache_warm" && charge)
          this.requests.cache.warm(`${entry.provider}/${entry.model}`, charge.totals, at);
        break;
      case "model_change": {
        this.usage.forgetReply();
        const event = this.timeline.switchModel(`${entry.provider}/${entry.modelId}`, at);
        if (event) this.#changed(["model"], { eventsAppend: [event] });
        break;
      }
      case "custom_message": {
        const { customType, content } = entry;
        this.#addTurn(entry.id, "custom", at, preview(content), { customType: customType ?? null });
        break;
      }
      case "custom": {
        const trace = traceOf(entry);
        if (trace?.kind === "provider_http_error" && typeof trace.status === "number")
          this.addHttpError(trace.status, at);
        break;
      }
      default:
    }
  }

  #takeMessage({ id, message }: MessageEntry, at: number, charge: Charge | undefined): void {
    switch (message.role) {
      case "user":
        this.#addTurn(id, "user", at, preview(message.content), { isHarnessInjected: false, harnessInjectionCount: 0 });
        break;
      case "system":
        this.#addTurn(id, "system", at, systemPreview(message));
        break;
      case "bashExecution": {
        const shown = !message.excludeFromContext;
        const text = preview(`!${message.command ?? ""}`);
        this.#addTurn(id, message.role, at, text, { isHarnessInjected: shown, harnessInjectionCount: Number(shown) });
        break;
      }
      case "assistant":
        this.#takeReply(id, message, at, charge);
        break;
      case "toolResult":
        this.#takeToolResult(id, message, charge);
        break;
      default:
    }
  }

  /** A turn that is no reply; what the user did not write counts as injected. */
  #addTurn(
    entryId: string,
    role: string,
    timestampMs: number,
    text: string,
    more: { customType?: string | null; isHarnessInjected?: boolean; harnessInjectionCount?: number } = {},
  ): void {
    const injected = { isHarnessInjected: true, harnessInjectionCount: 1 };
    const turn = this.timeline.addTurn({ entryId, role, timestampMs, preview: text, ...injected, ...more });
    this.#changed(["agents"], { turnsAppend: [turn] });
  }

  #takeSummary({ id, type, summary }: SummaryEntry, at: number, charge: Charge | undefined): void {
    const compaction = type === "compaction";
    this.requests.cache.forget();
    const turn = this.timeline.addTurn({
      entryId: id,
      role: compaction ? "compactionSummary" : "branchSummary",
      isHarnessInjected: true,
      harnessInjectionCount: 1,
      timestampMs: at,
      costUsd: charge?.totals.cost ?? 0,
      equivalentCost: charge?.totals.equivalentCost,
      cacheStatus: "fresh",
      preview: preview(summary ?? ""),
    });
    const event = this.timeline.addEvent(
      {
        kind: compaction ? "compaction" : "branch_switch",
        label: compaction ? "Compaction" : "Branch summary",
        detail: turn.preview || (compaction ? "Context compacted" : "Branch summary created"),
      },
      at,
      this.timeline.lastStep,
    );
    this.#changed(["context", "telemetry", "agents"], { turnsAppend: [turn], eventsAppend: [event] });
  }

  #takeReply(entryId: string, message: AssistantMessage, at: number, charge: Charge | undefined): void {
    const { catalog, pi } = this.#options;
    const { provider, model, api, responseModel } = message;
    this.agents.tools.beginReply(entryId);
    if (charge) this.usage.describe(message, charge.source);
    const cache = charge
      ? this.requests.cache.observe({
          model: modelKey(message),
          at,
          tokens: charge.totals,
          cost: charge.cost,
          rates: catalog.rates({ provider, model, api, ...(responseModel ? { responseModel } : {}) }),
          ttlMs: cacheTtlMs(pi.model),
        })
      : { status: "unknown" as const, missedTokens: 0, missedCost: 0 };
    if (cache.missedCost) this.usage.addCacheMiss(provider, responseModel ?? model, cache.missedCost);
    this.#keepInjections(entryId);
    const { turn, point, events } = this.timeline.addReply({
      entryId,
      message,
      at,
      totals: isPlaceholder(message) ? undefined : charge?.totals,
      cache,
      injections: this.context.injectionCount,
    });
    const added = { turnsAppend: [turn], pointsAppend: [point], eventsAppend: events };
    this.#changed(["telemetry", "model", "agents"], added);
  }

  #keepInjections(entryId: string): void {
    const { injections } = this.context;
    if (!injections.length) return;
    this.injections.set(entryId, injections);
    const [oldest] = this.injections.keys();
    if (this.injections.size > MAX_INJECTED && oldest !== undefined) this.injections.delete(oldest);
  }

  #takeToolResult(entryId: string, message: ToolMessage, charge: Charge | undefined): void {
    const { toolCallId, toolName, details, isError = false } = message;
    if (toolName === "codemode") this.codemode.restore(message, entryId, this.timeline.turns.length);
    this.finishTool({ entryId, toolCallId, toolName, details, totals: charge?.totals, isError });
  }

  #scriptResult(entryId: string): ScriptResult | undefined {
    const entry = this.#options.pi.sessions?.getEntry(entryId);
    return entry?.type === "message" && entry.message.role === "toolResult" ? entry.message : undefined;
  }
}

function mainStatus(working: boolean, run: RunRecord | undefined, stopReason: string | undefined): AgentStatus {
  if (working) return "running";
  if (run?.state === "interrupted") return "interrupted";
  return stopReason === "error" ? "error" : "complete";
}
