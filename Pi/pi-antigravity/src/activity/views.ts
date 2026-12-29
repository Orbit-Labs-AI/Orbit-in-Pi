import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { cellWidth, wrapText } from "../kit/layout/cells.ts";
import { fields, type Column } from "../kit/layout/columns.ts";
import { List } from "../kit/layout/list.ts";
import type { Reading } from "../kit/layout/reader.ts";
import type { View as PanelView, Views } from "../kit/layout/view.ts";
import { plural } from "../kit/text.ts";
import { withoutAddress } from "../swarm/mentions.ts";
import { isBusy, type SwarmMember } from "../swarm/status.ts";
import { STATE_WORDS, tallyOf } from "../swarm/text.ts";
import { ending } from "../text/cells.ts";
import { excerpt } from "../text/lines.ts";
import { nameOf, stateColor, stateSign } from "../transcript/speakers.ts";
import type { View } from "../transcript/view.ts";
import type { ActivityRecords, Item } from "./records.ts";
import type { Target } from "./target.ts";

const ALL = 1000;
/** The least room for a name, for what somebody does and for what about: with less, these get a row of their own. */
const [NAME, DEED, ABOUT] = [12, 10, 12];
const NAME_ROWS = 3;

const EVERYONE = "everyone";

const clock = (at: number): string => (at ? new Date(at).toTimeString().slice(0, 8) : "");

const dotted = (...words: readonly (string | undefined)[]): string => words.filter(Boolean).join(" · ");

const isTalk = ({ kind }: Item): boolean => kind === "message" || kind === "words";

const recipients = ({ to }: Item): string => `→ ${to.join(", ") || "the board"}`;

/** What an item is, beside its author; in the list of an agent, a message that it got names that. */
function whatOf(item: Item, agent?: SwarmMember): string {
  if (item.kind === "call") return item.step.name;
  if (item.kind === "error") return "the model failed";
  if (agent && item.by.name !== agent.name) return `← ${item.by.name}`;
  return item.kind === "words" && !item.to.length ? "says" : recipients(item);
}

const SIGNS = { running: "working", asking: "asking", done: "done", failed: "failed", cancelled: "stopped" } as const;

const stateOf = (item: Item): string | undefined =>
  item.kind === "call" ? SIGNS[item.step.state] : item.kind === "error" ? "failed" : undefined;

interface Row {
  readonly name: string;
  readonly state: string;
  /** Without one the row stands for all of them. */
  readonly member?: SwarmMember;
}

/** The kit wants a column that had to go read first, unless it is drawn to a width; what these say is said again inside. */
function rosterColumns(rows: readonly Row[], about: (row: Row) => string, style: View): Column<Row>[] {
  const drawn = (rank: number, cell: (row: Row) => string, paint: Column<Row>["paint"]): Column<Row> => ({
    head: "",
    rank,
    fill: Math.max(...rows.map((row) => cellWidth(cell(row)))),
    cell,
    ...(paint ? { paint } : {}),
  });
  const colored = (text: string, { member }: Row): string => style.paint(stateColor(member?.state ?? ""), text);
  return [
    { head: "", cell: ({ member }) => (member ? stateSign(member.state) : " "), paint: colored },
    {
      head: "",
      min: NAME,
      lines: NAME_ROWS,
      cell: ({ name }) => name,
      paint: (text, { member }) => (member ? nameOf({ ...member, name: text }, style) : style.title(text)),
    },
    drawn(1, ({ state }) => state, colored),
    {
      head: "",
      fill: ALL,
      min: ABOUT,
      cell: (row, width) => ending(about(row), width),
      paint: (text) => style.muted(text),
    },
    drawn(
      2,
      ({ member }) => member?.model ?? "",
      (text) => style.dim(text),
    ),
  ];
}

/** The agents of a conversation, what they said and did, and each of these in full; one opens from the other. */
export class ActivityViews {
  readonly #views: Views;
  readonly #records: ActivityRecords;
  readonly #style: View;
  readonly #lists = new Map<string, { readonly list: List<Item>; readonly items: () => readonly Item[] }>();
  readonly #drawn = new Map<string, Markdown>();
  #isTalkOnly = false;

  constructor(views: Views, records: ActivityRecords, style: View) {
    this.#views = views;
    this.#records = records;
    this.#style = style;
  }

  /** Something may be new. Who looks at the newest of a list goes on seeing the newest. */
  look(): void {
    const following = [...this.#lists.values()].filter(({ list, items }) => list.selected?.id === items().at(-1)?.id);
    if (!this.#records.look()) return;
    this.#drawn.clear();
    for (const { list } of following) list.press("end");
    this.#views.redraw();
  }

  open({ agent, message }: Target): PanelView {
    const { workers, coordinator } = this.#records.team;
    const first = workers.length ? this.#roster() : this.#timeline(coordinator);
    this.#views.open(first);
    if (message) {
      const all = this.#timeline();
      this.#views.open(all);
      all.open(message);
    } else if (agent && workers.length) this.#views.open(this.#timeline(agent));
    return first;
  }

  #roster(): List<Row> {
    const records = this.#records;
    const style = this.#style;
    const about = ({ member }: Row): string => {
      const last = records.team.posts.at(-1);
      if (!member) return last ? `${last.author}: ${excerpt(withoutAddress(last.text))}` : "";
      const { state, doing, task = "" } = member;
      return (isBusy(member) || state === "failed" ? doing : task) ?? "";
    };
    const items = (): Row[] => [
      { name: EVERYONE, state: plural(records.team.posts.length, "message") },
      ...records.team.members.map((member) => ({ name: member.name, state: STATE_WORDS[member.state], member })),
    ];
    const views = this.#views;
    return new List<Row>(views, {
      get title() {
        const { title, isSwarm } = records.team;
        return title || (isSwarm ? "Swarm" : "Agents");
      },
      get intro() {
        return tallyOf(records.team.tally);
      },
      items,
      id: ({ member }) => member?.conversationId ?? "",
      get columns() {
        return rosterColumns(items(), about, style);
      },
      note: ({ member }) => member && dotted(STATE_WORDS[member.state], member.role, member.model, member.task),
      empty: "",
      choose: { label: "open", run: ({ member }) => views.open(this.#timeline(member)) },
    });
  }

  #timeline(agent?: SwarmMember): List<Item> {
    const id = agent?.conversationId ?? "";
    const records = this.#records;
    const now = (): SwarmMember | undefined => records.team.members.find(({ conversationId }) => conversationId === id);
    const items = (): readonly Item[] => {
      const all = records.itemsOf(now());
      return this.#isTalkOnly ? all.filter(isTalk) : all;
    };
    const list = new List<Item>(this.#views, {
      title: agent?.name ?? `${records.team.name}: ${EVERYONE}`,
      get intro() {
        const member = now();
        if (!member) return "";
        const { state, doing, role, model, task } = member;
        return [dotted(role, model, STATE_WORDS[state], state === "waiting" ? "" : doing), task]
          .filter(Boolean)
          .join("\n");
      },
      items,
      id: (item) => item.id,
      columns: this.#columns(agent),
      detail: (item) => this.#reading(item),
      empty: "Nothing has been said or done yet.",
      find: true,
      actions: () => [
        {
          key: "m",
          label: this.#isTalkOnly ? "all steps" : "messages only",
          rank: 2,
          run: () => void (this.#isTalkOnly = !this.#isTalkOnly),
        },
      ],
    });
    list.press("end");
    this.#lists.set(id, { list, items });
    return list;
  }

  #columns(agent: SwarmMember | undefined): Column<Item>[] {
    const style = this.#style;
    const author: Column<Item> = {
      head: "",
      min: NAME,
      cell: ({ by }) => by.name,
      paint: (text, { by }) => nameOf({ ...by, name: text }, style),
    };
    return [
      {
        head: "",
        cell: (item) => (isTalk(item) ? "●" : stateSign(stateOf(item) ?? "")),
        paint: (text, item) => style.paint(isTalk(item) ? "accent" : stateColor(stateOf(item) ?? ""), text),
      },
      ...(agent ? [] : [author]),
      {
        head: "",
        min: DEED,
        cell: (item) => whatOf(item, agent),
        paint: (text, { kind }) => (kind === "call" ? style.title(text) : style.muted(text)),
      },
      {
        head: "",
        fill: ALL,
        min: ABOUT,
        cell: ({ about }, width) => ending(about, width),
        paint: (text, { kind }) => (kind === "call" ? style.muted(text) : text),
      },
      { head: "", rank: 1, cell: ({ at }) => clock(at), paint: (text) => style.dim(text) },
    ];
  }

  #reading(item: Item): Reading {
    const { by, at } = item;
    const read = this.#records.textOf(item);
    const number = item.kind === "message" ? item.id : `step ${item.step.idx}`;
    const state = stateOf(item);
    const facts = dotted(by.role, by.model, state && STATE_WORDS[state as keyof typeof STATE_WORDS], number, clock(at));
    const title = `${by.name} ${isTalk(item) ? "" : "· "}${whatOf(item)}`;
    const head: Reading["head"] = [(width, look) => wrapText(facts, width).map((row) => look.fg("muted", row))];
    if (!read) return { title, head, body: "AGY no longer has the text of this step.", actions: [] };
    const { args, text } = read;
    if (item.kind !== "call")
      return { title, head, body: [(width) => this.#markdown(item.id, text).render(width)], actions: [] };
    const missing = state === "working" || state === "asking" ? "It has no result yet." : "It gave no result.";
    return {
      title,
      head,
      body: [
        ...(args.length ? [(width: number, look: Parameters<typeof fields>[2]) => fields(args, width, look), ""] : []),
        text || missing,
      ],
      live: state === "working",
      actions: [],
    };
  }

  #markdown(id: string, text: string): Markdown {
    const known = this.#drawn.get(id) ?? new Markdown(text, 0, 0, getMarkdownTheme());
    this.#drawn.set(id, known);
    return known;
  }
}
