import type { AgentInspection, AgentRequestView } from "../protocol/inspection.ts";
import type { AgentNode, AgentStatus, DashboardSnapshot, ModeSummaryRow } from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import { field } from "./cells.ts";
import { Table } from "./columns.ts";
import type { DashboardHost, Frame, Hint, Tab, Update } from "./contract.ts";
import { fmtMs, fmtPct, fmtRate, fmtTok, fmtUsd } from "./format.ts";
import { Detail } from "./history.ts";
import { page } from "./list.ts";
import { mark, type Mark, type Palette } from "./palette.ts";
import { fold, Selection, type Row } from "./rows.ts";
import { group, tiles, type Group } from "./sheet.ts";

const SIGNS: Readonly<Record<AgentStatus, Mark>> = {
  running: ["accent", "●"],
  complete: ["muted", "✓"],
  interrupted: ["warn", "◌"],
  error: ["warn", "✕"],
};

/** What a row says of an agent, of all agents of a kind, or of one request. */
interface Work {
  readonly kind: string;
  readonly model: string;
  readonly turns: string;
  readonly ttftMs: number | null;
  readonly effTps: number | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly cache: string;
  readonly costUsd: number | null;
}

/** Every group of the tab has these columns, so that agents, kinds and requests can be compared. */
function workTable(cols: number, p: Palette, cache: string): Table<Work> {
  const known = (value: number | null, format: (value: number) => string): string =>
    value === null ? "" : p.fg2(format(value));
  return new Table<Work>(cols, p, Number.POSITIVE_INFINITY, [
    { head: "kind", width: 14, words: true, from: 70, cell: ({ kind }) => p.muted(kind) },
    { head: "model", width: 25, words: true, from: 118, cell: ({ model }) => p.muted(model) },
    { head: "turns", width: 7, cell: ({ turns }) => p.fg2(turns) },
    { head: "TTFT", width: 9, from: 84, cell: ({ ttftMs }) => known(ttftMs, fmtMs) },
    { head: "EFF TPS", width: 13, from: 62, cell: ({ effTps }) => known(effTps, fmtRate) },
    { head: "input", width: 8, from: 100, cell: ({ input }) => known(input, fmtTok) },
    { head: "output", width: 8, from: 100, cell: ({ output }) => known(output, fmtTok) },
    { head: cache, width: 8, cell: (work) => p.fg2(work.cache) },
    { head: "cost", width: 9, cell: ({ costUsd }) => (costUsd === null ? "" : p.fg(fmtUsd(costUsd))) },
  ]);
}

const cacheOf = (pct: number | null): string => (pct === null ? "" : fmtPct(pct));

const workOf = (node: AgentNode): Work => ({
  ...node,
  kind: node.mode === "main" ? "" : node.mode,
  model: field(node, node.model ?? ""),
  turns: String(node.turns),
  input: node.tokens.input,
  output: node.tokens.output,
  cache: cacheOf(node.cacheHitPct),
});

interface FlattenedAgentRow {
  node: AgentNode;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
}

function flattenAgentTree(nodes: readonly AgentNode[], collapsedSet: ReadonlySet<string>): FlattenedAgentRow[] {
  const byKey = new Map<string, AgentNode>();
  const childrenMap = new Map<string, AgentNode[]>();
  for (const n of nodes) byKey.set(n.agentKey, n);
  const roots: AgentNode[] = [];
  for (const n of nodes) {
    if (n.parentAgentKey && byKey.has(n.parentAgentKey) && n.parentAgentKey !== n.agentKey) {
      const list = childrenMap.get(n.parentAgentKey) ?? [];
      list.push(n);
      childrenMap.set(n.parentAgentKey, list);
    } else {
      roots.push(n);
    }
  }
  const result: FlattenedAgentRow[] = [];
  const visited = new Set<string>();
  const walk = (node: AgentNode, depth: number): void => {
    if (visited.has(node.agentKey)) return;
    visited.add(node.agentKey);
    const children = childrenMap.get(node.agentKey) ?? [];
    const collapsed = collapsedSet.has(node.agentKey);
    result.push({ node, depth, hasChildren: children.length > 0, collapsed });
    if (!collapsed) {
      for (const child of children) walk(child, depth + 1);
    }
  };
  for (const r of roots) walk(r, 0);
  return result;
}

/** An agent below the one that started it, with what is unusual about it. */
function agentName({ node, depth, hasChildren, collapsed }: FlattenedAgentRow, p: Palette): string {
  const exit = node.exitCode ? ` exit ${node.exitCode}` : "";
  const doubt = node.unresolvedOverlap ? p.warn(" ?") : "";
  const note = p.muted(equivalentNote({ cost: node.costUsd, equivalentCost: node.tokens.equivalentCost }));
  const indent = "  ".repeat(Math.min(depth, 5));
  return `${indent}${p.muted(fold(hasChildren, collapsed))} ${mark(p, SIGNS[node.status])} ${p.fg(field(node, node.label))}${p.warn(exit)}${doubt}${note}`;
}

function agentTiles({ agents, telemetry }: DashboardSnapshot, cols: number, p: Palette): string[] {
  const { nativeTotals: main, unattributedChildTotals: child, grandTotals: all } = telemetry;
  const failed = agents.nodes.filter(({ status }) => status === "error").length;
  const stopped = agents.nodes.filter(({ status }) => status === "interrupted").length;
  const ends = [failed > 0 && `✕ ${failed} failed`, stopped > 0 && `◌ ${stopped} stopped`].filter(Boolean).join(", ");
  const share = all.cost > 0 ? fmtPct((100 * child.cost) / all.cost) : "";
  return tiles(
    [
      {
        name: "Running",
        value: String(agents.activeAgents),
        tone: agents.activeAgents ? "accent" : undefined,
        remarks: [`of ${agents.totalAgents}, with the main session`, `of ${agents.totalAgents}`],
      },
      ends
        ? {
            name: "Not finished",
            value: String(failed + stopped),
            tone: "warn",
            remarks: [ends, ends.replaceAll(" failed", "").replaceAll(" stopped", "")],
          }
        : { name: "Finished", value: String(agents.totalAgents - agents.activeAgents) },
      { name: "Cost of agents", value: fmtUsd(child.cost), remarks: [share && `${share} of all`] },
      {
        name: `All together${equivalentNote(all)}`,
        value: fmtUsd(all.cost),
        remarks: [`${fmtUsd(main.cost)} by the main session`, `${fmtUsd(main.cost)} main`],
      },
    ],
    cols,
    p,
  );
}

/** The kinds of agents. Where each has a single one, the agents above say the same. */
function kinds(rows: readonly ModeSummaryRow[], cols: number, p: Palette): Group {
  const several = rows.filter(({ mode }) => mode !== "main");
  if (!several.some(({ agents }) => agents > 1)) return { title: "Kinds", rows: [] };
  const state = ({ active, failed }: ModeSummaryRow): string =>
    active ? `${active} running` : failed ? `${failed} cut short` : "finished";
  const work = (row: ModeSummaryRow): Work => ({
    kind: state(row),
    model: "",
    turns: String(row.turns),
    ttftMs: null,
    effTps: null,
    input: row.tokens.input,
    output: row.tokens.output,
    cache: cacheOf(row.cacheHitPct),
    costUsd: row.costUsd,
  });
  const names = new Map(several.map((row) => [work(row), `${field(row, row.label)} × ${row.agents}`]));
  return workTable(cols, p, "cache").group("Kinds", [...names.keys()], (row) => p.fg2(names.get(row) ?? ""), false);
}

function requests({ node, requests: all }: AgentInspection, cols: number, p: Palette): Group {
  const title = `Requests of ${field(node, node.label)}`;
  if (!all.length) return group(title, [{ name: "Not known", remarks: ["only the bill was reported"] }], cols, p);
  const work = (request: AgentRequestView): Work => ({
    ...request,
    kind: field(request, request.stopReason ?? ""),
    model: field(request, request.model ?? ""),
    turns: "",
    cache: request.cacheRead === null ? "" : fmtTok(request.cacheRead),
  });
  const names = new Map(all.map((request, i) => [work(request), `${i + 1}  ${field(request, request.state)}`]));
  return workTable(cols, p, "cached").group(title, [...names.keys()], (row) => p.fg2(names.get(row) ?? ""));
}

/** What the totals do not hold. */
function leftOut({ agents }: DashboardSnapshot, cols: number, p: Palette): Group {
  return group(
    "Left out",
    [
      agents.unresolvedOverlap && {
        name: "Marked ?",
        remarks: [p.warn("! may be in the main session already"), "not in the totals"],
      },
      agents.rejectedEvents > 0 && {
        name: "Reports",
        value: String(agents.rejectedEvents),
        tone: "warn",
        remarks: ["! refused, they fit no request"],
      },
    ],
    cols,
    p,
  );
}

export class Agents implements Tab {
  readonly label = "Agents";
  readonly short = "Agt";
  readonly hints: readonly Hint[] = [
    ["↑↓", "select"],
    ["Space", "fold"],
    ["Enter", "requests"],
    ["Esc", "back"],
    ["q", "close"],
  ];

  readonly #selection = new Selection();
  readonly #collapsed = new Set<string>();
  readonly #detail: Detail<{ kind: "agent"; agentKey: string }>;
  #nodes: readonly AgentNode[] = [];
  #rows: FlattenedAgentRow[] = [];

  constructor(host: DashboardHost) {
    this.#detail = new Detail(host);
  }

  badge({ agents }: DashboardSnapshot) {
    return agents.activeAgents && agents.totalAgents > 1 ? ` ●${agents.activeAgents}` : "";
  }

  receive({ snapshot }: Update) {
    const { nodes } = snapshot.agents;
    if (this.#nodes === nodes) return;
    const selected = this.#rows[this.#selection.index]?.node.agentKey;
    this.#nodes = nodes;
    this.#rows = flattenAgentTree(nodes, this.#collapsed);
    const at = selected === undefined ? -1 : this.#rows.findIndex((row) => row.node.agentKey === selected);
    this.#selection.index = at < 0 ? this.#selection.at(this.#rows.length) : at;
  }

  #inspect(node: AgentNode) {
    this.#detail.open = true;
    this.#detail.load({ kind: "agent", agentKey: node.agentKey });
  }

  press(key: string) {
    if (this.#selection.move(key, this.#rows.length)) return;
    if (key === "escape") this.#detail.open = false;
    const row = this.#rows[this.#selection.index];
    if (!row) return;
    if (key === "enter") return this.#inspect(row.node);
    if (!row.hasChildren || !["space", "left", "right"].includes(key)) return;
    if (key === "left" || (key === "space" && !row.collapsed)) this.#collapsed.add(row.node.agentKey);
    else this.#collapsed.delete(row.node.agentKey);
    this.#rows = flattenAgentTree(this.#nodes, this.#collapsed);
  }

  draw(frame: Frame): Row[] {
    const { snap, cols, p } = frame;
    const table = workTable(cols, p, "cache");
    const inspection = this.#detail.open ? this.#detail.value : null;
    return page(
      frame,
      [...agentTiles(snap, cols, p), ""],
      {
        head: table.head("Agents"),
        items: this.#rows,
        selection: this.#selection,
        minimum: 6,
        empty: "None yet.",
        render: (row) => table.row(agentName(row, p), workOf(row.node)),
        click: (index, row) => {
          if (this.#selection.index === index) this.#inspect(row.node);
          this.#selection.index = index;
        },
      },
      [
        ...(inspection ? [requests(inspection, cols, p)] : []),
        kinds(snap.agents.byMode, cols, p),
        leftOut(snap, cols, p),
      ],
    );
  }
}
