import { createHash } from "node:crypto";
import type { AgentInspection, AgentRequestView } from "../protocol/inspection.ts";
import type { AgentNode, TranslatorBucketSummary } from "../protocol/snapshot.ts";
import type { PriceCatalog } from "../usage/catalog.ts";
import { pricedTotals } from "../usage/cost.ts";
import {
  addGrowth,
  addTotals,
  cacheHit,
  emptyTotals,
  hasUsage,
  promptTokens,
  raiseTotals,
  subtractTotals,
  sumTotals,
  type Totals,
} from "../usage/totals.ts";
import type { AgentRequests } from "./observation-ledger.ts";
import type { SessionAgent } from "./session-agent.ts";
import { SessionClaims } from "./session-claims.ts";
import { callKey, type NativeUsage, type ScriptUsage, type UsageReport } from "./tool-agents.ts";
import type { ToolChild } from "./tool-children.ts";

interface AgentSources {
  readonly sessionId: string;
  readonly catalog: PriceCatalog;
  readonly native: NativeUsage;
  readonly reports: readonly UsageReport[];
  readonly children: readonly ToolChild[];
  readonly observed: readonly AgentRequests[];
  readonly sessions: readonly SessionAgent[];
  readonly linked: readonly SessionAgent[];
  readonly scripts: readonly ScriptUsage[];
  readonly activeScripts: number;
  readonly translator: TranslatorBucketSummary;
}

interface ParentHint {
  readonly id: string;
  readonly toolCallId: string | null;
  readonly source: string;
}

/** An agent in the tree, and what the sources found so far say about its usage. */
interface Placed {
  readonly node: AgentNode;
  /** What was added for it to the usage Pi's totals miss. */
  counted?: Totals;
  /** Another source counted its usage before. */
  accounted: boolean;
  /** Its requests were reported one by one. A session file can hold several runs, so such reports count and the file does not. */
  exact: boolean;
  parent?: ParentHint;
}

type NodeSeed = Pick<
  AgentNode,
  "agentKey" | "mode" | "source" | "agentId" | "label" | "status" | "turns" | "requests" | "tokens" | "nativeIncluded"
> &
  Partial<AgentNode>;

const derived = (tokens: Totals) => ({ cacheHitPct: cacheHit(tokens), costUsd: tokens.cost });

/** Legacy sessions allowed names longer than a dashboard question. Shorten only the lookup key, never the id. */
function inspectionKey(key: string): string {
  return key.length <= 16 * 1024 ? key : `long:${createHash("sha256").update(key, "utf16le").digest("hex")}`;
}

export function agentNode(seed: NodeSeed): AgentNode {
  return {
    parentAgentKey: "main",
    provider: null,
    model: null,
    ttftMs: null,
    effTps: null,
    exitCode: null,
    toolCallId: null,
    childSessionId: null,
    ...seed,
    agentKey: inspectionKey(seed.agentKey),
    ...derived(seed.tokens),
  };
}

const scopedCall = (reply: string | undefined, id: string | null): string | null => id && callKey(reply, id);

function callCounts(ids: Iterable<string | null>): ReadonlyMap<string | null, number> {
  const counts = new Map<string | null, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

/**
 * Every agent but Pi itself, from all sources that know of it. The same agent can be in the details of its tool, in
 * reports of its requests and in a session file; it becomes one node, and its usage is counted once.
 */
export class AgentTree {
  readonly nodes: AgentNode[] = [];
  readonly inspections = new Map<string, AgentInspection>();
  readonly unattributed = emptyTotals();
  readonly #sources: AgentSources;
  readonly #placed: Placed[] = [];
  readonly #replies = new Map<AgentNode, string | undefined>();
  readonly #byCall = new Map<string, Placed | null>();
  readonly #byCallAgent = new Map<string, Placed>();
  readonly #claims: SessionClaims<Placed>;
  /** Tool calls whose details counted usage. Agents of the same call can still have more of their own. */
  readonly #detailed = new Set<string | null>();

  constructor(sources: AgentSources) {
    this.#sources = sources;
    this.#claims = new SessionClaims(sources.sessions, sources.linked);
    this.#addReports();
    for (const child of sources.children) this.#addChild(child);
    this.#addObserved();
    this.#addSessions();
    for (const run of sources.linked) {
      const placed = this.#addSession(run);
      if (this.#claims.find(run.sessionId, run.sessionFile)?.overlaps(run.tokens)) placed.node.unresolvedOverlap = true;
      this.#count(placed, run.tokens);
    }
    this.#addScripts();
    this.#addTranslator();
    this.#resolveParents();
  }

  #add(seed: NodeSeed, requests: AgentRequestView[] = []): Placed {
    const node = agentNode(seed);
    const placed: Placed = { node, accounted: false, exact: false };
    this.nodes.push(node);
    this.#placed.push(placed);
    this.inspections.set(node.agentKey, { node, requests });
    return placed;
  }

  /** Adds usage Pi's totals miss: all of an agent's at first, and later only what it grew by. */
  #count(placed: Placed, totals: Totals): void {
    const { node, counted } = placed;
    if (node.nativeIncluded || node.unresolvedOverlap || !hasUsage(totals)) return;
    if (counted) {
      addGrowth(this.unattributed, counted, totals);
      return;
    }
    addTotals(this.unattributed, totals);
    placed.counted = { ...totals };
  }

  /** Two sources report the same work at different times: the larger count is the later one. */
  #raise(node: AgentNode, totals: Totals): boolean {
    const raised = raiseTotals(node.tokens, totals);
    if (raised) Object.assign(node, derived(node.tokens));
    return raised;
  }

  #indexCall(reply: string | undefined, placed: Placed): string | null {
    this.#replies.set(placed.node, reply);
    const call = scopedCall(reply, placed.node.toolCallId);
    if (call) {
      this.#byCall.set(call, this.#byCall.has(call) ? null : placed);
      this.#byCallAgent.set(callKey(placed.node.agentId, call), placed);
    }
    return call;
  }

  #worker(call: string | null, id: string, count: number | undefined): Placed | undefined {
    if (!call) return undefined;
    return (
      this.#byCallAgent.get(callKey(id, call)) ?? (count === 1 ? (this.#byCall.get(call) ?? undefined) : undefined)
    );
  }

  /** Usage entries, one node for each mode and label. An entry that names the call of an agent in the tree is that agent's. */
  #addReports(): void {
    const { reports, children, observed } = this.#sources;
    if (!reports.length) return;
    const shown = new Set<string | undefined>();
    for (const { assistantId, toolCallId, tokens } of children)
      if (hasUsage(tokens)) shown.add(callKey(assistantId, toolCallId));
    for (const { named, anchorId, reportsUsage, totals } of observed)
      if (reportsUsage && named.toolCallId && hasUsage(totals)) shown.add(callKey(anchorId, named.toolCallId));
    const own = reports.filter(({ call }) => call === undefined || !shown.has(call));
    for (const [key, group] of Map.groupBy(own, ({ mode, label }) => `${mode}\0${label}`)) {
      const last = group.at(-1);
      if (!last) continue;
      this.#add({
        agentKey: `usage:${key}`,
        mode: last.mode,
        source: "pi.appendUsage",
        agentId: last.label,
        label: last.label,
        status: "complete",
        provider: last.provider,
        model: last.model,
        turns: group.length,
        requests: group.length,
        tokens: sumTotals(...group.map(({ totals }) => totals)),
        exitCode: 0,
        nativeIncluded: true,
      });
    }
  }

  #addChild(child: ToolChild): void {
    const { native, catalog } = this.#sources;
    const { assistantId, toolCallId, agentId, sessionId, sessionFile, parentAgentId } = child;
    const placed = this.#add({
      agentKey: `child:${child.key}`,
      mode: child.mode,
      source: child.toolName,
      agentId,
      label: child.label,
      status: child.status,
      provider: child.provider,
      model: child.model,
      turns: child.turns,
      requests: child.turns,
      tokens: { ...pricedTotals(child.tokens, child, catalog) },
      exitCode: child.exitCode,
      nativeIncluded: child.nativeIncluded || native.has(callKey(assistantId, toolCallId)),
      toolCallId,
      childSessionId: sessionId,
    });
    const { node } = placed;
    if (!node.nativeIncluded && assistantId && native.couldHold(assistantId, node.tokens))
      node.unresolvedOverlap = true;
    if (parentAgentId) placed.parent = { id: parentAgentId, toolCallId, source: child.toolName };
    const call = this.#indexCall(assistantId, placed);
    this.#claims.note(placed, sessionId, sessionFile);
    if (node.nativeIncluded || !hasUsage(node.tokens)) return;
    this.#count(placed, node.tokens);
    this.#detailed.add(call);
  }

  #addObserved(): void {
    const { observed } = this.#sources;
    const calls = callCounts(observed.map(({ named, anchorId }) => scopedCall(anchorId, named.toolCallId)));
    for (const agent of observed) {
      const { toolCallId, childSessionId, childSessionFile } = agent.named;
      const call = scopedCall(agent.anchorId, toolCallId);
      const session = this.#claims.find(childSessionId, childSessionFile)?.last;
      const known =
        session && this.#replies.get(session.node) === agent.anchorId
          ? session
          : this.#worker(call, agent.agentId, calls.get(call));
      if (known && !known.exact) this.#enrich(known, agent);
      else this.#addAgent(agent);
    }
  }

  /** The timing, and the exact usage, of an agent its tool already named. */
  #enrich(placed: Placed, agent: AgentRequests): void {
    const { node } = placed;
    const { named, last, totals } = agent;
    node.ttftMs = named.ttftMs;
    node.effTps = agent.rate;
    node.requests = Math.max(node.requests, agent.count);
    if (agent.running) node.status = "running";
    node.childSessionId ??= named.childSessionId;
    this.#indexSession(placed, agent);
    if (agent.reportsUsage) {
      placed.exact = true;
      if (hasUsage(totals)) {
        this.#raise(node, totals);
        node.turns = Math.max(node.turns, agent.count);
        node.provider ??= last?.provider ?? null;
        node.model ??= last?.model ?? null;
        this.#count(placed, totals);
      }
    }
    this.inspections.get(node.agentKey)?.requests.push(...agent.views);
  }

  #addAgent(agent: AgentRequests): void {
    const { native } = this.#sources;
    const { source, agentId, anchorId, named, totals, last } = agent;
    const { toolCallId } = named;
    const key = `agent:${source}\0${agentId}`;
    const placed = this.#add(
      {
        agentKey: this.inspections.has(key) ? `${key}\0${anchorId}` : key,
        mode: agent.mode,
        source,
        agentId,
        label: `${source}/${agentId}`,
        status: agent.status,
        provider: last?.provider ?? null,
        model: last?.model ?? null,
        turns: agent.count,
        requests: agent.count,
        ttftMs: named.ttftMs,
        effTps: agent.rate,
        tokens: { ...totals },
        nativeIncluded: toolCallId !== null && native.has(callKey(anchorId, toolCallId)),
        toolCallId,
        childSessionId: named.childSessionId,
      },
      agent.views,
    );
    const { node } = placed;
    placed.exact = agent.reportsUsage;
    const call = this.#indexCall(anchorId, placed);
    placed.accounted = node.nativeIncluded || this.#detailed.has(call);
    this.#indexSession(placed, agent);
    // The first contract reports no input and no cost: nothing one could add up.
    if (placed.accounted || !agent.reportsUsage) return;
    if (toolCallId && native.couldHold(anchorId, totals)) node.unresolvedOverlap = true;
    this.#count(placed, totals);
  }

  #indexSession(placed: Placed, { source, named }: AgentRequests): void {
    const { childSessionId, childSessionFile, parentAgentId, toolCallId } = named;
    this.#claims.note(placed, placed.node.childSessionId === childSessionId ? childSessionId : null, childSessionFile);
    if (parentAgentId) placed.parent ??= { id: parentAgentId, toolCallId, source };
  }

  #addSessions(): void {
    const { sessions } = this.#sources;
    const calls = callCounts(sessions.map(({ assistantId, toolCallId }) => scopedCall(assistantId, toolCallId)));
    for (const session of sessions) {
      const { sessionId, sessionFile, toolCallId, label } = session;
      const call = scopedCall(session.assistantId, toolCallId);
      const group = this.#claims.find(sessionId, sessionFile);
      const known = group?.last ?? this.#worker(call, label, calls.get(call));
      if (known) {
        const remaining = group ? group.remaining(session) : session;
        if (remaining) this.#complete(known, remaining);
        continue;
      }
      if (group?.linked) continue;
      const placed = this.#addSession(session);
      this.#claims.note(placed, sessionId, sessionFile);
      this.#placeSession(placed, session);
      if (!this.#detailed.has(call)) this.#count(placed, session.tokens);
    }
  }

  /** The file of an agent already in the tree can be ahead of what was reported. */
  #complete(placed: Placed, session: SessionAgent): void {
    const { node } = placed;
    const { tokens } = session;
    if (session.nativeIncluded) this.#withdraw(placed);
    if (placed.exact) return;
    if (this.#raise(node, tokens)) {
      node.turns = Math.max(node.turns, session.turns);
      node.requests = Math.max(node.requests, session.requests);
      node.model = session.model || node.model;
      node.provider = session.provider || node.provider;
    }
    // The details of its call counted it, though not on this node.
    const call = scopedCall(this.#replies.get(node), node.toolCallId);
    if (placed.accounted || (this.#detailed.has(call) && !placed.counted)) return;
    this.#count(placed, tokens);
  }

  /** Pi's totals hold the agent after all. */
  #withdraw(placed: Placed): void {
    if (placed.counted) subtractTotals(this.unattributed, placed.counted);
    delete placed.counted;
    delete placed.node.unresolvedOverlap;
    placed.node.nativeIncluded = true;
  }

  #addSession(session: SessionAgent): Placed {
    const { key, sessionId, tokens } = session;
    return this.#add({
      agentKey: `session:${key}`,
      mode: session.mode,
      source: "child-session",
      agentId: sessionId ?? session.label,
      label: session.label,
      status: session.status,
      provider: session.provider,
      model: session.model,
      turns: session.turns,
      requests: session.requests,
      tokens: { ...tokens },
      nativeIncluded: session.nativeIncluded,
      toolCallId: session.toolCallId,
      childSessionId: sessionId,
    });
  }

  #placeSession(placed: Placed, { assistantId, parentAgentId, parentSession, toolCallId }: SessionAgent): void {
    this.#replies.set(placed.node, assistantId);
    const parent = this.#claims.find(null, parentSession)?.last;
    if (parentAgentId) placed.parent = { id: parentAgentId, toolCallId, source: "child-session" };
    else if (parent && parent !== placed) placed.node.parentAgentKey = parent.node.agentKey;
  }

  /** The models codemode scripts call themselves; Pi's totals hold their usage. */
  #addScripts(): void {
    const { scripts, activeScripts } = this.#sources;
    if (!scripts.length && !activeScripts) return;
    const failed = scripts.some(({ isError }) => isError);
    this.#add({
      agentKey: "codemode:models",
      mode: "codemode",
      source: "codemode",
      agentId: "models",
      label: "Codemode modelCalls",
      status: activeScripts ? "running" : failed ? "error" : "complete",
      turns: scripts.length,
      requests: scripts.length,
      tokens: sumTotals(...scripts.map(({ totals }) => totals)),
      nativeIncluded: true,
    });
  }

  /** The Translator's receipts stand beside all other totals and are never added to them. */
  #addTranslator(): void {
    const { attempts, reported, unreported, totals } = this.#sources.translator;
    if (!attempts) return;
    this.#add({
      agentKey: "translator:receipts",
      mode: "translator",
      source: "translator",
      agentId: "receipts",
      label: `Translator (${reported}/${attempts} reported)`,
      status: unreported && !reported ? "error" : "complete",
      turns: attempts,
      requests: attempts,
      tokens: {
        ...emptyTotals(),
        ...totals,
        totalTokens: totals ? promptTokens(totals) + totals.output : 0,
      },
      nativeIncluded: false,
    });
  }

  #resolveParents(): void {
    const byKey = new Map(this.nodes.map((node) => [node.agentKey, node]));
    const byAgent = Map.groupBy(this.nodes, ({ agentId }) => agentId);
    for (const { node, parent } of this.#placed)
      if (parent) node.parentAgentKey = this.#parentKey(node, parent, byKey, byAgent);
    for (const node of this.nodes) breakLoop(node, byKey);
  }

  /** An agent names its parent by key or by id. Ids repeat, so one of the same call and source comes first. */
  #parentKey(
    node: AgentNode,
    { id, toolCallId, source }: ParentHint,
    byKey: ReadonlyMap<string, AgentNode>,
    byAgent: ReadonlyMap<string, readonly AgentNode[]>,
  ): string {
    if (id === "main" || id === this.#sources.sessionId) return "main";
    const exact = byKey.get(id);
    if (exact && exact !== node) return exact.agentKey;
    const kinship = (other: AgentNode): number =>
      (toolCallId !== null && other.toolCallId === toolCallId && this.#replies.get(node) === this.#replies.get(other)
        ? 2
        : 0) + (other.source === source ? 1 : 0);
    const [closest] = (byAgent.get(id.replace(/^agent:/, "")) ?? [])
      .filter((other) => other !== node)
      .toSorted((a, b) => kinship(b) - kinship(a));
    return closest?.agentKey ?? "main";
  }
}

/** Moves an agent to the top when its parents lead back to it instead of there. */
function breakLoop(node: AgentNode, byKey: ReadonlyMap<string, AgentNode>): void {
  const seen = new Set([node.agentKey]);
  for (let key = node.parentAgentKey; key && key !== "main"; key = byKey.get(key)?.parentAgentKey ?? "main") {
    if (seen.has(key)) {
      node.parentAgentKey = "main";
      return;
    }
    seen.add(key);
  }
}
