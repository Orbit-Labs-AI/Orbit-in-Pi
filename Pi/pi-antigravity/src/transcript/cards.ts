import type { AcpPlanEntry } from "../acp/types.ts";
import type { AgyEvent, SwarmEvent } from "../entries.ts";
import { countMembers } from "../swarm/status.ts";
import { blockCard } from "./block-card.ts";
import { toolCard } from "./tool-card.ts";
import { firstLine, joined, type View } from "./view.ts";

export function planProgress(entries: readonly AcpPlanEntry[], maxStep: number): { done: string; step: string } {
  const completed = entries.filter(({ status }) => status === "completed").length;
  const current = entries.find(({ status }) => status === "in_progress");
  return {
    done: `${completed}/${entries.length}`,
    step: current ? ` · ▶ ${firstLine(current.content, maxStep) ?? ""}` : "",
  };
}

function planEntry({ status, content, priority }: AcpPlanEntry, view: View): string {
  const box = {
    completed: () => view.paint("success", "[✓]"),
    in_progress: () => view.paint("accent", "[▶]"),
  }[status ?? ""];
  return `  ${joined(box?.() ?? view.muted("[ ]"), content, priority && view.dim(`(${priority})`))}`;
}

type Member = NonNullable<SwarmEvent["swarmMembers"]>[number];

function memberLine({ name, role, phase = "", killed, model }: Member, view: View): string {
  const state = killed ? "killed" : phase.trim().toLowerCase();
  const color = { killed: "dim", working: "accent", running: "accent", waiting: "success" } as const;
  const painted = view.paint(Object.hasOwn(color, state) ? color[state as keyof typeof color] : "muted", state);
  return `  ${joined(name, view.dim(`[${role}]`), painted, model && view.dim(`(${model})`))}`;
}

type CardsByKind = {
  readonly [K in AgyEvent["kind"]]: (event: Extract<AgyEvent, { kind: K }>, view: View) => string[];
};

const CARDS: CardsByKind = {
  tool_call: toolCard,
  content_block: ({ block }, view) => blockCard(block, view),
  plan: ({ planEntries: entries = [], planText = "" }, view) => {
    const { done, step } = planProgress(entries, 80);
    const about = entries.length ? `${done} completed${step}` : (firstLine(planText, 120) ?? "updated");
    return [
      `📋 ${view.title("Plan")} ${view.muted(about)}`,
      ...view.details(
        () => entries.map((entry) => planEntry(entry, view)),
        // A plan is there to be read, so it is shown whole.
        () => (!entries.length && planText ? view.block(planText, "toolOutput", Number.POSITIVE_INFINITY) : []),
      ),
    ];
  },
  mode_change: ({ mode = "unknown" }, view) => [`⚙ ${view.title("AGY mode")} ${view.paint("accent", `→ ${mode}`)}`],
  // Written by releases up to 0.0.20; one without members said nothing.
  swarm_activity: ({ swarmMembers: members = [], swarmTitle }, view) => {
    if (!members.length) return [];
    const { working, waiting, killed } = countMembers(members);
    const about = `${working} working · ${waiting} waiting${killed ? ` · ${killed} killed` : ""}`;
    return [
      `🐝 ${view.title(swarmTitle || "Swarm")} ${view.muted(about)}`,
      ...view.details(() => members.map((member) => memberLine(member, view))),
    ];
  },
  unknown_update: ({ name, raw }, view) => [
    `◇ ${view.title(`AGY update: ${name || "unknown"}`)}`,
    ...view.details(() => (raw === undefined ? [] : view.json(raw, "dim"))),
  ],
  notice: ({ text = "" }, view) => [`${view.paint("error", "⚠")} ${view.muted(text)}`],
};

export function cardLines(event: AgyEvent | undefined, view: View): string[] {
  const card = event && Object.hasOwn(CARDS, event.kind) ? CARDS[event.kind] : undefined;
  // SAFETY: the card was looked up by the event's own kind.
  return card
    ? (card as (event: AgyEvent, view: View) => string[])(event as AgyEvent, view)
    : [view.dim("◇ Antigravity event")];
}
