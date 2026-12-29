import { cellWidth, shorten } from "../kit/layout/cells.ts";
import { Line } from "../kit/layout/line.ts";
import { pack } from "../kit/layout/pack.ts";
import { withoutAddress } from "../swarm/mentions.ts";
import type { MemberState, SwarmMember, SwarmStatus } from "../swarm/status.ts";
import { STATE_WORDS, tallyOf } from "../swarm/text.ts";
import { ending } from "../text/cells.ts";
import { excerpt } from "../text/lines.ts";
import { nameOf, stateColor, stateSign } from "./speakers.ts";
import type { View } from "./view.ts";

/** Who needs somebody stays in sight the longest, who is done goes first. */
const RANKS: Readonly<Record<MemberState, number>> = {
  asking: 0,
  failed: 0,
  working: 1,
  waiting: 2,
  done: 3,
  stopped: 3,
  ended: 3,
};
/** How much of what an agent does stands beside its name, the most that leaves room for all of them. */
const DETAILS = [44, 24, 0];
const MAX_NAME = 24;
const GAP = 2;
/** Below this width a message has a row of its own under its author. */
const NARROW = 60;

export type OpenActivity = (about?: string) => void;

interface Chip {
  readonly member: SwarmMember;
  readonly rank: number;
  readonly name: string;
  readonly detail: string;
}

function chipOf(member: SwarmMember, most: number, width: number): Chip {
  const { state, doing } = member;
  const word = STATE_WORDS[state];
  const said = state === "working" ? doing : [word, state !== "waiting" && doing].filter(Boolean).join(": ");
  const detail = most ? ending(said ?? word, most) : "";
  return { member, rank: RANKS[state], name: shorten(member.name, Math.min(MAX_NAME, width - 2)), detail };
}

const widthOf = ({ name, detail }: Chip): number => 2 + cellWidth(name) + (detail ? 1 + cellWidth(detail) : 0);

function crew(members: readonly SwarmMember[], width: number, rows: number, view: View, open: OpenActivity): Line[] {
  const more = (hidden: number): string => `+${hidden}`;
  for (const most of DETAILS) {
    const chips = members.map((member) => chipOf(member, most, width));
    const column = most ? Math.max(...chips.map(widthOf)) : 0;
    if (column > width) continue;
    const packing = {
      width: (chip: Chip) => column || widthOf(chip),
      more: (n: number) => more(n).length,
      gap: GAP,
      rows,
    };
    const { rows: shown, hidden } = pack(chips, width, packing);
    if (hidden.length && most) continue;
    const lines = shown.map((row) => {
      const line = new Line("", () => open());
      for (const [index, chip] of row.entries()) {
        const { member, name, detail } = chip;
        const before = row[index - 1];
        if (before) line.add(" ".repeat(Math.max(0, column - widthOf(before)) + GAP));
        const color = stateColor(member.state);
        const said = `${view.paint(color, stateSign(member.state))} ${nameOf({ ...member, name }, view)}`;
        line.add(said + (detail ? ` ${view.dim(detail)}` : ""), () => open(`@${member.name}`));
      }
      return line;
    });
    if (hidden.length) lines.at(-1)?.add(" ".repeat(GAP) + view.muted(more(hidden.length)));
    return lines;
  }
  return [];
}

function newest(team: SwarmStatus, width: number, rows: number, view: View, open: OpenActivity) {
  const post = team.posts.at(-1);
  if (!post || !rows) return [];
  const act = (): void => open(`#${post.seq}`);
  const to = team.recipientsOf(post).join(", ") || "the board";
  const author = team.memberNamed(post.author) ?? { name: post.author };
  const who = `${nameOf(author, view)} ${view.dim(`→ ${to}:`)}`;
  const text = excerpt(withoutAddress(post.text));
  if (width >= NARROW || rows < 2) return [new Line(ending(`${who} ${text}`, width), act)];
  return [new Line(ending(who, width), act), new Line(ending(text, width), act)];
}

function heading(team: SwarmStatus, width: number, view: View, open: OpenActivity): Line {
  const title = team.title || (team.isSwarm ? "Swarm" : "Agents");
  const signs = [...team.tally]
    .map(([state, count]) => view.paint(stateColor(state), `${stateSign(state)}${count}`))
    .join(" ");
  const [words, hint] = [tallyOf(team.tally), "/agy activity"];
  const room = width - 2;
  const hasWords = cellWidth(title) + 2 + cellWidth(words) <= room;
  const short = shorten(title, Math.max(4, room - 2 - cellWidth(hasWords ? words : signs)));
  const said = hasWords ? view.muted(words) : signs;
  const line = new Line(`${view.paint("accent", "◆")} ${view.name("accent", short)}  ${said}`, () => open());
  return line.width + 2 + cellWidth(hint) <= width ? line.add(`  ${view.dim(hint)}`) : line;
}

/** A team in few rows: how many do what, each agent with what it does, and the newest message. */
export function teamRows(team: SwarmStatus, width: number, rows: number, view: View, open: OpenActivity): Line[] {
  const said = newest(team, width, rows > 4 ? 2 : rows > 2 ? 1 : 0, view, open);
  const members = crew(team.members, width, Math.max(1, rows - 1 - said.length), view, open);
  return [heading(team, width, view, open), ...members, ...said];
}
