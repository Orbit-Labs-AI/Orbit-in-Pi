import { clean } from "../format.ts";
import type { Column } from "../kit/layout/columns.ts";
import type { Line } from "../kit/layout/line.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Reading } from "../kit/layout/reader.ts";
import type { Action } from "../kit/layout/view.ts";
import { plural } from "../kit/text.ts";
import type { AgentInspection, AgentRequestView } from "../protocol/inspection.ts";
import type { AgentNode, AgentStatus, DashboardSnapshot } from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import type { Mark } from "./colors.ts";
import type { Preview, Surroundings, Tab, Update } from "./contract.ts";
import { flow, tiles } from "./figures.ts";
import { fmtMs, fmtPct, fmtRate, fmtTok, fmtUsd, providerPrefix } from "./format.ts";
import { Detail, Glance } from "./history.ts";
import { belowFigures, FOLD, foldAction, folds, previewOf, tableBlocks } from "./list-tab.ts";

const SIGNS: Readonly<Record<AgentStatus, Mark>> = {
  running: ["accent", "●"],
  complete: ["muted", "✓"],
  interrupted: ["warning", "◌"],
  error: ["warning", "✕"],
};
const WORDS: Readonly<Record<AgentStatus, string>> = {
  running: "running",
  complete: "finished",
  interrupted: "stopped",
  error: "failed",
};

interface Row {
  readonly node: AgentNode;
  readonly depth: number;
  /** Undefined without agents below it. */
  readonly isOpen: boolean | undefined;
}

/** The agents below those that started them, without what is folded. */
function treeRows(nodes: readonly AgentNode[], folded: ReadonlySet<string>): Row[] {
  const known = new Set(nodes.map(({ agentKey }) => agentKey));
  const parentOf = ({ agentKey, parentAgentKey: parent }: AgentNode): string | undefined =>
    parent && parent !== agentKey && known.has(parent) ? parent : undefined;
  const children = Map.groupBy(nodes, parentOf);
  const visited = new Set<string>();
  const walk = (node: AgentNode, depth: number): Row[] => {
    if (visited.has(node.agentKey)) return [];
    visited.add(node.agentKey);
    const below = children.get(node.agentKey) ?? [];
    const isOpen = below.length ? !folded.has(node.agentKey) : undefined;
    return [{ node, depth, isOpen }, ...(isOpen ? below.flatMap((child) => walk(child, depth + 1)) : [])];
  };
  return (children.get(undefined) ?? []).flatMap((node) => walk(node, 0));
}

/** An agent with what is unusual about it. */
function agentName({ node, depth, isOpen }: Row): string {
  const fold = isOpen === undefined ? FOLD.none : isOpen ? FOLD.open : FOLD.closed;
  const exit = node.exitCode ? ` exit ${node.exitCode}` : "";
  const note = equivalentNote({ cost: node.costUsd, equivalentCost: node.tokens.equivalentCost });
  return `${"  ".repeat(Math.min(depth, 5))}${fold}${clean(node.label)}${exit}${node.unresolvedOverlap ? " ?" : ""}${note}`;
}

const known = (value: number | null, format: (value: number) => string): string =>
  value === null ? "" : format(value);

function agentColumns(look: Look): Column<Row>[] {
  const muted = (text: string): string => look.fg("muted", text);
  return [
    {
      head: "",
      cell: ({ node }) => SIGNS[node.status][1],
      paint: (text, { node }) => look.fg(SIGNS[node.status][0], text),
    },
    { head: "agent", min: 14, lines: 3, cell: agentName },
    { head: "kind", rank: 6, cell: ({ node }) => (node.mode === "main" ? "" : node.mode), paint: muted },
    { head: "model", min: 12, lines: 1, rank: 5, cell: ({ node }) => clean(node.model ?? ""), paint: muted },
    { head: "turns", align: "right", rank: 2, cell: ({ node }) => String(node.turns) },
    { head: "TTFT", align: "right", rank: 4, cell: ({ node }) => known(node.ttftMs, fmtMs) },
    { head: "speed", align: "right", rank: 3, cell: ({ node }) => known(node.effTps, fmtRate) },
    { head: "input", align: "right", rank: 8, cell: ({ node }) => fmtTok(node.tokens.input) },
    { head: "output", align: "right", rank: 7, cell: ({ node }) => fmtTok(node.tokens.output) },
    { head: "cache", align: "right", rank: 1, cell: ({ node }) => known(node.cacheHitPct, fmtPct) },
    { head: "cost", align: "right", cell: ({ node }) => fmtUsd(node.costUsd) },
  ];
}

type Request = AgentRequestView & { readonly number: number };

function requestColumns(look: Look): Column<Request>[] {
  return [
    { head: "", align: "right", cell: ({ number }) => String(number), paint: (text) => look.fg("muted", text) },
    {
      head: "request",
      min: 10,
      cell: ({ state, stopReason }) => [state, stopReason].filter(Boolean).join(", "),
    },
    {
      head: "model",
      min: 12,
      cell: ({ provider, model, costUsd, equivalentCost }) =>
        clean(providerPrefix(provider) + (model ?? "") + equivalentNote({ cost: costUsd ?? 0, equivalentCost })),
      paint: (text) => look.fg("muted", text),
    },
    { head: "TTFT", align: "right", cell: ({ ttftMs }) => known(ttftMs, fmtMs) },
    { head: "speed", align: "right", cell: ({ effTps }) => known(effTps, fmtRate) },
    { head: "input", align: "right", cell: ({ input }) => known(input, fmtTok) },
    { head: "output", align: "right", cell: ({ output }) => known(output, fmtTok) },
    { head: "cached", align: "right", cell: ({ cacheRead }) => known(cacheRead, fmtTok) },
    { head: "cost", align: "right", cell: ({ costUsd }) => known(costUsd, fmtUsd) },
  ];
}

function agentFigures({ agents, telemetry }: DashboardSnapshot, width: number, look: Look): string[] {
  const { nativeTotals: main, unattributedChildTotals: child, grandTotals: all } = telemetry;
  const count = (wanted: AgentStatus): number => agents.nodes.filter(({ status }) => status === wanted).length;
  const [failed, stopped] = [count("error"), count("interrupted")];
  return tiles(
    [
      {
        name: "Running",
        value: String(agents.activeAgents),
        color: agents.activeAgents ? "accent" : undefined,
        remarks: [`of ${agents.totalAgents}, with the main session`],
      },
      failed + stopped > 0
        ? {
            name: "Not finished",
            value: String(failed + stopped),
            color: "warning",
            remarks: [failed > 0 && `✕ ${failed} failed`, stopped > 0 && `◌ ${stopped} stopped`],
          }
        : { name: "Finished", value: String(agents.totalAgents - agents.activeAgents) },
      {
        name: "Cost of agents",
        value: fmtUsd(child.cost),
        remarks: [equivalentNote(child).trim(), all.cost > 0 && `${fmtPct((100 * child.cost) / all.cost)} of all`],
      },
      {
        name: "All together",
        value: fmtUsd(all.cost),
        remarks: [equivalentNote(all).trim(), `${fmtUsd(main.cost)}${equivalentNote(main)} by the main session`],
      },
    ],
    width,
    look,
    true,
  );
}

/** Who works for the session, as a tree, and the requests of each agent. */
export class Agents implements Tab {
  readonly label = "Agents";
  readonly about = "who works, how fast and at what cost";
  readonly beside = 200;
  readonly #look: Look;
  readonly #detail: Detail<{ kind: "agent"; agentKey: string }>;
  readonly #glance = new Glance();
  readonly #folded = new Set<string>();
  readonly #bodies = new WeakMap<AgentInspection, Reading["body"]>();
  readonly #list: List<Row>;
  #snap: DashboardSnapshot | undefined;
  #rows: readonly Row[] = [];

  constructor(around: Surroundings) {
    this.#look = around.look;
    this.#detail = new Detail(around);
    this.#list = new List<Row>(around, {
      title: this.label,
      items: () => this.#rows,
      id: ({ node }) => node.agentKey,
      columns: agentColumns(around.look),
      empty: "None yet.",
      detail: (row) => this.#read(row),
      actions: (row) => (row?.isOpen === undefined ? [] : [foldAction(row.isOpen, () => this.press("space"))]),
    });
  }

  get actions(): readonly Action[] {
    return this.#list.actions;
  }

  badge({ agents }: DashboardSnapshot): string {
    return agents.activeAgents && agents.totalAgents > 1 ? ` ●${agents.activeAgents}` : "";
  }

  receive({ snapshot, delta }: Update): void {
    if (delta.type === "snapshot") this.#detail.forget();
    if (this.#snap?.agents.nodes !== snapshot.agents.nodes) this.#rows = treeRows(snapshot.agents.nodes, this.#folded);
    this.#snap = snapshot;
  }

  press(key: string, text = ""): boolean {
    const row = this.#list.selected;
    const open = row?.isOpen === undefined ? undefined : folds(key, row.isOpen);
    if (row && open !== undefined) {
      if (open) this.#folded.delete(row.node.agentKey);
      else this.#folded.add(row.node.agentKey);
      this.#rows = treeRows(this.#snap?.agents.nodes ?? [], this.#folded);
      return true;
    }
    if (key === "left" && row?.node.parentAgentKey) this.#list.select(row.node.parentAgentKey);
    return key === "left" || this.#list.press(key, text);
  }

  scroll(rows: number): void {
    this.#list.scroll(rows);
  }

  draw(width: number, rows: number, look: Look): Line[] {
    const snap = this.#snap;
    return belowFigures((room) => (snap ? agentFigures(snap, room, look) : []), this.#list, width, rows, look);
  }

  preview(): Preview | undefined {
    return previewOf(
      this.#list,
      this.#glance,
      ({ node }) => node.agentKey,
      (row) => this.#read(row),
    );
  }

  #read({ node }: Row): Reading {
    const { tokens } = node;
    const [color] = SIGNS[node.status];
    const head = (width: number, look: Look): string[] => [
      ...flow(
        [
          [color, WORDS[node.status] + (node.exitCode ? ` with exit code ${node.exitCode}` : "")],
          node.mode !== "main" && node.mode,
          clean(providerPrefix(node.provider) + (node.model ?? "")),
        ],
        width,
        look,
      ),
      ...flow(
        [
          [
            "text",
            `${fmtUsd(node.costUsd)}${equivalentNote({ cost: node.costUsd, equivalentCost: tokens.equivalentCost })}`,
          ],
          plural(node.turns, "turn"),
          node.effTps !== null && fmtRate(node.effTps),
          node.ttftMs !== null && `TTFT ${fmtMs(node.ttftMs)}`,
          `${fmtTok(tokens.input)} in, ${fmtTok(tokens.output)} out`,
          tokens.cacheRead > 0 && `${fmtTok(tokens.cacheRead)} cached`,
          node.cacheHitPct !== null && `${fmtPct(node.cacheHitPct)} hit`,
        ],
        width,
        look,
      ),
      ...flow(
        [
          node.mode !== "main" && node.agentId !== node.label && `ID: ${clean(node.agentId)}`,
          node.toolCallId && `Call: ${clean(node.toolCallId)}`,
          node.childSessionId && node.childSessionId !== node.agentId && `Session: ${clean(node.childSessionId)}`,
        ],
        width,
        look,
      ),
      ...(node.unresolvedOverlap
        ? flow(
            [["warning", "! It may be in the main session's bill already, so the totals leave it out."]],
            width,
            look,
          )
        : []),
    ];
    return { title: clean(node.label), head: [head], body: this.#body(node) };
  }

  #body(node: AgentNode): Reading["body"] {
    if (node.mode === "main") return "Its requests are the steps of the Trajectory.";
    const answer = this.#detail.of({ kind: "agent", agentKey: node.agentKey }, `${node.requests} ${node.status}`);
    if (answer === undefined) return "Reading…";
    if (!answer?.requests.length) return "Its requests are not known: only the bill was reported.";
    const known = this.#bodies.get(answer);
    if (known) return known;
    const requests = answer.requests.map((request, at) => ({ ...request, number: at + 1 }));
    const body = tableBlocks(requestColumns(this.#look), requests);
    this.#bodies.set(answer, body);
    return body;
  }
}
