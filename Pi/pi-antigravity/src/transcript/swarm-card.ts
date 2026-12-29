import type { SwarmEvent } from "../entries.ts";
import { formatDuration, plural } from "../kit/text.ts";
import { tallyOf, wordFor } from "../swarm/text.ts";
import { joined } from "../text/lines.ts";
import { indented, marked, type Part } from "./card.ts";
import { nameOf, stateColor, stateSign } from "./speakers.ts";
import type { View } from "./view.ts";

type Member = NonNullable<SwarmEvent["swarmMembers"]>[number];

const WORDS_OF_0_0_20: Readonly<Record<string, string>> = { running: "working", killed: "stopped" };

function stateOf({ phase = "", killed }: Member): string {
  const word = killed ? "killed" : phase.trim().toLowerCase();
  return WORDS_OF_0_0_20[word] ?? word;
}

function memberRow(member: Member, view: View): Part {
  const state = stateOf(member);
  const { role, model, task } = member;
  const about = [role !== "coordinator" && role !== member.name && role, model, task].filter(Boolean).join(" · ");
  return marked(
    view.paint(stateColor(state), stateSign(state)),
    joined(nameOf(member, view), view.paint(stateColor(state), wordFor(state)), about && view.dim(about)),
  );
}

/** A Swarm at its end; one of an early release says how it stood in between, and one without members said nothing. */
export function swarmCard(event: SwarmEvent, view: View): Part[] {
  const { swarmMembers: members = [], swarmTitle, team, isCutOff, messages = 0, durationMs = 0 } = event;
  if (!members.length) return [];
  const states = new Map<string, number>();
  for (const member of members) states.set(stateOf(member), (states.get(stateOf(member)) ?? 0) + 1);
  const name = swarmTitle ? `Swarm “${swarmTitle}”` : "Swarm";
  const facts = [messages && plural(messages, "message"), durationMs && formatDuration(durationMs)];
  return [
    marked(
      view.paint("accent", "◆"),
      joined(view.name("accent", team ? `${name} is over` : name), ` ${view.dim(facts.filter(Boolean).join(" · "))}`),
    ),
    indented(view.muted(tallyOf(states))),
    ...(isCutOff ? [indented(view.paint("warning", "AGY ended while some of them were still at work."))] : []),
    ...view.details(() => members.map((member) => indented(memberRow(member, view)))),
  ];
}
