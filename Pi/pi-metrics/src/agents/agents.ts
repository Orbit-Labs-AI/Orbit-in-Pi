import { MODE_LABELS } from "../contract/observation.ts";
import { AGENT_MODES } from "../kit/metrics/contract.ts";
import type { AgentInspection } from "../protocol/inspection.ts";
import type { AgentNode, DashboardAgents, ModeSummaryRow } from "../protocol/snapshot.ts";
import type { PriceCatalog } from "../usage/catalog.ts";
import type { Totals } from "../usage/totals.ts";
import { ChildSessions } from "./child-sessions.ts";
import { ObservationLedger } from "./observation-ledger.ts";
import type { SessionAgentSource } from "./session-agent.ts";
import { ToolAgents } from "./tool-agents.ts";
import { agentNode, AgentTree } from "./tree.ts";

export type MainAgent = Pick<
  AgentNode,
  "status" | "provider" | "model" | "turns" | "requests" | "ttftMs" | "effTps" | "tokens"
>;

interface AgentsOptions {
  readonly catalog: PriceCatalog;
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  readonly linked: SessionAgentSource;
  readonly previous: ObservationLedger | undefined;
}

function modeRow(nodes: readonly AgentNode[], mode: ModeSummaryRow["mode"]): ModeSummaryRow {
  const count = (test: (node: AgentNode) => boolean): number => nodes.filter(test).length;
  const active = count(({ status }) => status === "running");
  const amount = (key: "cost" | "equivalentCost") =>
    nodes.reduce((sum, node) => sum + (node.unresolvedOverlap ? 0 : (node.tokens[key] ?? 0)), 0);
  return {
    mode,
    label: MODE_LABELS[mode],
    agents: nodes.length,
    active,
    failed: count(({ status }) => status === "error" || status === "interrupted"),
    turns: nodes.reduce((sum, { turns }) => sum + turns, 0),
    costUsd: amount("cost"),
    equivalentCost: amount("equivalentCost"),
    nativeIncluded: nodes.every(({ nativeIncluded }) => nativeIncluded),
    ...(nodes.some(({ unresolvedOverlap }) => unresolvedOverlap) ? { unresolvedOverlap: true } : {}),
  };
}

/** One row for each way agents work, in the order the modes are listed; that of Pi itself comes with every overview. */
function modeRows(nodes: readonly AgentNode[]): ModeSummaryRow[] {
  const byMode = Map.groupBy(nodes, ({ mode }) => mode);
  return AGENT_MODES.flatMap((mode) =>
    mode === "main" || !byMode.has(mode) ? [] : modeRow(byMode.get(mode) ?? [], mode),
  );
}

interface BuiltTree {
  readonly version: string;
  readonly tree: AgentTree;
  readonly rows: readonly ModeSummaryRow[];
}

export class Agents {
  readonly observations: ObservationLedger;
  readonly tools: ToolAgents;
  readonly sessions: ChildSessions;
  readonly #options: Omit<AgentsOptions, "previous" | "sessionFile">;
  #built: BuiltTree | undefined;

  constructor({ previous, sessionFile, ...options }: AgentsOptions) {
    this.#options = options;
    this.observations = new ObservationLedger(options.catalog, previous?.unfinished);
    this.sessions = new ChildSessions(options.catalog, sessionFile);
    this.tools = new ToolAgents(this.sessions);
  }

  get version(): string {
    const { linked } = this.#options;
    return [this.observations, this.tools, this.sessions, linked].map(({ version }) => version).join("|");
  }

  get unattributed(): Totals {
    return this.#current().tree.unattributed;
  }

  /** Whether usage of some agent may be in Pi's totals already, so that it is in no other. */
  get unresolvedOverlap(): boolean {
    return this.#current().rows.some(({ unresolvedOverlap }) => unresolvedOverlap);
  }

  overview(main: MainAgent): DashboardAgents {
    const { tree, rows } = this.#current();
    const nodes = [this.#root(main), ...tree.nodes];
    return {
      unresolvedOverlap: this.unresolvedOverlap,
      totalAgents: nodes.length,
      activeAgents: nodes.filter(({ status }) => status === "running").length,
      rejectedEvents: this.observations.rejected,
      byMode: [
        modeRow(
          nodes.filter(({ mode }) => mode === "main"),
          "main",
        ),
        ...rows,
      ],
      nodes,
    };
  }

  inspect(agentKey: string): AgentInspection | null {
    return this.#current().tree.inspections.get(agentKey) ?? null;
  }

  #root(main: MainAgent): AgentNode {
    const { sessionId } = this.#options;
    return agentNode({
      ...main,
      agentKey: "main",
      parentAgentKey: null,
      mode: "main",
      source: "session",
      agentId: sessionId,
      label: "Main Session",
      nativeIncluded: true,
    });
  }

  #current(): BuiltTree {
    const { version } = this;
    if (this.#built?.version !== version) {
      const { observations, tools, sessions } = this;
      const { catalog, sessionId, linked } = this.#options;
      const tree = new AgentTree({
        sessionId,
        catalog,
        native: tools.native,
        reports: tools.reports,
        children: tools.children,
        observed: [...observations.agents.values()],
        sessions: sessions.agents,
        linked: linked.agents,
        scripts: [...tools.scripts.values()],
        activeScripts: tools.activeScripts,
      });
      this.#built = { version, tree, rows: modeRows(tree.nodes) };
    }
    return this.#built as BuiltTree;
  }
}
