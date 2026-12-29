import type { MemberState, SwarmMember, SwarmStatus } from "./status.ts";

export const STATE_WORDS: Readonly<Record<MemberState, string>> = {
  asking: "needs approval",
  failed: "failed",
  working: "working",
  waiting: "waiting",
  done: "done",
  stopped: "stopped",
  ended: "ended",
};

/** A stored state in words; one of an early release as it stands. */
export const wordFor = (state: string): string => (STATE_WORDS as Readonly<Record<string, string>>)[state] ?? state;

/** How many members do what, first those that need somebody: `1 needs approval · 2 working · 3 done`. */
export function tallyOf(states: ReadonlyMap<string, number>): string {
  const words = Object.entries(STATE_WORDS);
  return words.flatMap(([state, word]) => (states.has(state) ? `${states.get(state)} ${word}` : [])).join(" · ");
}

const boardText = ({ posts }: SwarmStatus): string => `board #${posts.at(-1)?.seq ?? 0}`;

export function swarmSummary(status: SwarmStatus): string {
  return `🐝 Swarm "${status.name}": ${[tallyOf(status.tally), boardText(status)].filter(Boolean).join(" · ")}`;
}

export function swarmReport(status: SwarmStatus, agent?: SwarmMember): string {
  return [
    `🐝 Swarm: ${status.name} (${boardText(status)})`,
    `  coordinator: ${status.coordinatorId}`,
    `  summary:     ${tallyOf(status.tally)}`,
    ...(agent ? [agent] : status.members).map(
      ({ name, role, state, model }) => `  - ${name} [${role}]: ${STATE_WORDS[state]}${model ? ` (${model})` : ""}`,
    ),
  ].join("\n");
}
