import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { AgentMessageEvent, AgentWork, CallLine, Speaker, ToolCallsEvent } from "../entries.ts";
import { cellWidth } from "../kit/layout/cells.ts";
import { plural } from "../kit/text.ts";
import { wordFor } from "../swarm/text.ts";
import { ending } from "../text/cells.ts";
import { joined } from "../text/lines.ts";
import { indented, marked, type Part } from "./card.ts";
import { markOf, nameOf, stateColor } from "./speakers.ts";
import type { View } from "./view.ts";

/** Rows of a closed message, and of the task an agent starts with, which the reader seldom needs. */
const WORDS = 8;
const TASK = 3;
/** With less room than this for a task, a closed card leaves it out. */
const LEAST_TASK = 12;

type Words = readonly (string | undefined | false)[];

const dotted = (...words: Words): string => words.filter(Boolean).join(" · ");

export const timeOf = (at: number | undefined): string => (at ? new Date(at).toTimeString().slice(0, 5) : "");

/** Role, model and task of an agent, the task as far as there is room. Who leads has the user's own task. */
function aboutSpeaker({ role, model, task }: Speaker, width: number, view: View): string[] {
  const known = dotted(role !== "coordinator" && role, model);
  if (!known && !task) return [];
  const left = width - cellWidth(known) - 3;
  if (view.expanded || !task || cellWidth(task) <= left) return view.remark(dotted(known, task), width);
  return view.remark(dotted(known, left >= LEAST_TASK && ending(task, left)), width);
}

interface Head {
  readonly from: Speaker;
  readonly to?: readonly string[] | undefined;
  readonly tags?: Words;
}

/** `● parser → coordinator  #4 · 22:33`, and who parser is, below it where that does not fit beside it. */
export function head({ from, to, tags = [] }: Head, view: View): Part[] {
  const names = to?.length ? to.map((name) => nameOf({ name }, view)).join(view.dim(", ")) : view.muted("the board");
  const said = dotted(...tags);
  const who = joined(nameOf(from, view), to && `${view.dim("→")} ${names}`, said && ` ${view.dim(said)}`);
  return [
    marked(markOf(from, view), (width) => {
      const about = aboutSpeaker(from, width, view);
      const row = [who, ...about].join("  ");
      return about.length < 2 && cellWidth(row) <= width ? [row] : [...wrapTextWithAnsi(who, width), ...about];
    }),
  ];
}

const CALL_SIGNS = { running: ["…", "muted"], done: ["✓", "success"], failed: ["✗", "error"] } as const;

export function callSign(state: CallLine["state"], view: View): string {
  const [sign, color] = state === "not made" ? (["·", "muted"] as const) : CALL_SIGNS[state];
  return view.paint(color, sign);
}

const callRow = ({ name, about, state }: CallLine, view: View, who = ""): Part =>
  marked(callSign(state, view), joined(who, view.title(name), about && view.muted(about)));

/** `read_file ×9, edit_file ×2, run_command`, the tool that was used most first. */
function tally(calls: readonly CallLine[]): string {
  const counts = new Map<string, number>();
  for (const { name } of calls) counts.set(name, (counts.get(name) ?? 0) + 1);
  const sorted = [...counts].sort(([, a], [, b]) => b - a);
  return sorted.map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(", ");
}

/** One row for all calls, which opens to one for each. That some failed is said on the closed one too. */
export function callsOf({ calls = [], earlier = 0 }: AgentWork, view: View, who = ""): Part[] {
  const [first] = calls;
  if (!first) return [];
  const count = calls.length + earlier;
  if (count === 1) return [callRow(first, view, who)];
  const failed = calls.filter(({ state }) => state === "failed").length;
  const failure = failed ? view.muted(", ") + view.paint("error", `${failed} failed`) : "";
  const about = `${view.muted(plural(count, "call"))}${failure}${view.muted(`: ${tally(calls)}`)}`;
  return [
    marked(view.muted(view.expanded ? "▾" : "▸"), joined(who, about)),
    ...view.details(
      () => (earlier ? [indented(view.dim(`… ${earlier} before these, in /agy activity`))] : []),
      () => calls.map((call) => indented(callRow(call, view))),
    ),
  ];
}

function workOf(work: AgentWork, view: View): Part[] {
  const { state = "", reason } = work;
  const failure = reason ? [view.paint(stateColor(state), dotted(wordFor(state), reason))] : [];
  return [...callsOf(work, view), ...failure].map((part) => indented(part));
}

const endOf = ({ state, reason }: AgentWork): string => (state && !reason ? wordFor(state) : "");

export function messageCard(event: AgentMessageEvent, view: View): Part[] {
  const { from, to, text, isBrief, seq, timestamp } = event;
  if (!text) return head({ from, to }, view);
  const tags = [isBrief && "task", endOf(event), seq !== undefined && `#${seq}`, timeOf(timestamp)];
  return [
    ...head({ from, to, tags }, view),
    indented(view.words(text, isBrief ? TASK : WORDS)),
    ...workOf(event, view),
  ];
}

export function callsCard(event: ToolCallsEvent, view: View): Part[] {
  const { from, timestamp } = event;
  if (from.role && from.role !== "coordinator")
    return [...head({ from, tags: [endOf(event), timeOf(timestamp)] }, view), ...workOf(event, view)];
  return callsOf(event, view, `${nameOf(from, view)} `);
}
