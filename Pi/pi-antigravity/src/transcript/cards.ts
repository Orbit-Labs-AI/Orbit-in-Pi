import type { AcpPlanEntry } from "../acp/types.ts";
import type { AgyEvent } from "../entries.ts";
import { firstLine, joined } from "../text/lines.ts";
import { blockCard } from "./block-card.ts";
import { indented, marked, type Part } from "./card.ts";
import { callsCard, messageCard } from "./message-card.ts";
import { handed } from "./speakers.ts";
import { swarmCard } from "./swarm-card.ts";
import { toolCard } from "./tool-card.ts";
import type { View } from "./view.ts";

export function planProgress(entries: readonly AcpPlanEntry[], maxStep: number): { done: string; step: string } {
  const completed = entries.filter(({ status }) => status === "completed").length;
  const current = entries.find(({ status }) => status === "in_progress");
  return {
    done: `${completed}/${entries.length}`,
    step: current ? ` · ▶ ${firstLine(current.content, maxStep) ?? ""}` : "",
  };
}

function planEntry({ status, content, priority }: AcpPlanEntry, view: View): Part {
  const box = {
    completed: () => view.paint("success", "✓"),
    in_progress: () => view.paint("accent", "▶"),
  }[status ?? ""];
  return indented(marked(box?.() ?? view.muted("○"), joined(content, priority && view.dim(`(${priority})`))));
}

type CardsByKind = {
  readonly [K in AgyEvent["kind"]]: (event: Extract<AgyEvent, { kind: K }>, view: View) => readonly Part[];
};

const CARDS: CardsByKind = {
  tool_call: toolCard,
  tool_calls: callsCard,
  agent_message: messageCard,
  swarm_activity: swarmCard,
  content_block: blockCard,
  plan: (event, view) => {
    const { planEntries: entries = [], planText = "" } = event;
    const { done, step } = planProgress(entries, 80);
    const about = entries.length ? `${done} completed${step}` : (firstLine(planText, 120) ?? "updated");
    return [
      handed(event, view, view.title("plan"), view.muted(about)),
      ...view.details(
        () => entries.map((entry) => planEntry(entry, view)),
        () => (!entries.length && planText ? [indented(view.words(planText))] : []),
      ),
    ];
  },
  mode_change: (event, view) => [
    handed(event, view, view.title("mode"), view.paint("accent", event.mode ?? "unknown")),
  ],
  unknown_update: (event, view) => [
    handed(event, view, view.title(`update "${event.name || "unknown"}"`)),
    ...view.details(() => (event.raw === undefined ? [] : view.json(event.raw, "dim").map((line) => indented(line)))),
  ],
  notice: ({ text = "" }, view) => [marked(view.paint("warning", "!"), view.muted(text))],
};

export function cardParts(event: AgyEvent | undefined, view: View): readonly Part[] {
  const card = event && Object.hasOwn(CARDS, event.kind) ? CARDS[event.kind] : undefined;
  // SAFETY: the card was looked up by the event's own kind.
  return card
    ? (card as (event: AgyEvent, view: View) => readonly Part[])(event as AgyEvent, view)
    : [view.dim("◇ Antigravity event")];
}
