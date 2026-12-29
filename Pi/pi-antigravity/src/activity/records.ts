import { SWARM_TOOLS } from "../acp/tool-calls.ts";
import { plainText } from "../kit/text.ts";
import type { BoardPost } from "../swarm/board.ts";
import { withoutAddress } from "../swarm/mentions.ts";
import type { SwarmMember, SwarmStatus } from "../swarm/status.ts";
import type { AgentStep } from "../telemetry/agent-steps.ts";
import type { TelemetryReader } from "../telemetry/reader.ts";
import { excerpt } from "../text/lines.ts";
import { redactSecrets } from "../text/redact.ts";

/** AGY writes the time of a message without the parts of a second: it comes after the steps that led to it. */
const SECOND_MS = 999;

export interface ActivitySource {
  readonly crew: () => SwarmStatus;
  readonly reader: Pick<TelemetryReader, "readAgentSteps" | "readStepText">;
}

interface ItemOf<K extends string> {
  readonly kind: K;
  /** `#12` for a message on the board, else the conversation and the step. */
  readonly id: string;
  readonly at: number;
  readonly by: SwarmMember;
  /** Whom it is for; none for what everybody can read. */
  readonly to: readonly string[];
  readonly about: string;
}

type BoardItem = ItemOf<"message"> & { readonly post: BoardPost };

/** Something an agent said or did: a message on the board, words of its own, a call of a tool or how it failed. */
export type Item = BoardItem | (ItemOf<"words" | "call" | "error"> & { readonly step: AgentStep });

interface ItemText {
  readonly args: readonly (readonly [name: string, value: string])[];
  readonly text: string;
}

const safe = (text: string): string => redactSecrets(plainText(text));

const itemOf = (post: BoardPost, team: SwarmStatus): BoardItem => {
  const { seq, author, at, text } = post;
  const stranger = { name: author || "unidentified agent", role: "", conversationId: "", state: "ended" } as const;
  return {
    kind: "message",
    id: `#${seq}`,
    at: at + SECOND_MS,
    by: team.memberNamed(author) ?? stranger,
    to: team.recipientsOf(post),
    about: excerpt(withoutAddress(text)),
    post,
  };
};

export function boardItems(team: SwarmStatus, agent?: SwarmMember, message?: string): BoardItem[] {
  const posts = message ? team.posts.filter(({ seq }) => message === `#${seq}`) : team.posts;
  return posts
    .map((post) => itemOf(post, team))
    .filter(({ by, to }) => !agent || by.name === agent.name || to.includes(agent.name) || to.includes("all"));
}

function itemsOf(by: SwarmMember, step: AgentStep, isAmongAll: boolean): Item[] {
  const { idx, at, about, name, kind, calls } = step;
  const item = { id: `${by.conversationId}/${idx}`, at, by, about, step, to: [] };
  if (kind === "error") return [{ ...item, kind }];
  const to = by.startedBy && !calls.length ? [by.startedBy.agent.name] : [];
  if (kind === "answer") return about ? [{ ...item, kind: "words", to }] : [];
  // The message itself is there, and among all agents nobody looks for who read the board when.
  if (kind !== "tool" || name === "post_message" || (isAmongAll && SWARM_TOOLS.has(name))) return [];
  return [{ ...item, kind: "call" }];
}

/** All that AGY keeps of a conversation and of the agents that work for it, read again only when it wrote something. */
export class ActivityRecords {
  readonly #source: ActivitySource;
  #team: SwarmStatus;
  #stamp: string;
  /** By agent, and under an empty name of all of them. */
  readonly #items = new Map<string, readonly Item[]>();
  readonly #texts = new Map<string, ItemText | undefined>();

  constructor(source: ActivitySource) {
    this.#source = source;
    this.#team = source.crew();
    this.#stamp = this.#stampOf(this.#team);
  }

  get team(): SwarmStatus {
    return this.#team;
  }

  look(): boolean {
    const team = this.#source.crew();
    const stamp = this.#stampOf(team);
    if (stamp === this.#stamp) return false;
    this.#team = team;
    this.#stamp = stamp;
    this.#items.clear();
    this.#texts.clear();
    return true;
  }

  /** What an agent said and did and what it was told, or all of that of all agents; the newest comes last. */
  itemsOf(agent?: SwarmMember): readonly Item[] {
    const key = agent?.conversationId ?? "";
    const known = this.#items.get(key);
    if (known) return known;
    const team = this.#team;
    const messages = boardItems(team, agent);
    const steps = (agent ? [agent] : team.members).flatMap((member) =>
      this.#source.reader.readAgentSteps(member.conversationId).flatMap((step) => itemsOf(member, step, !agent)),
    );
    const items = [...messages, ...steps].sort((a, b) => a.at - b.at);
    this.#items.set(key, items);
    return items;
  }

  /** What somebody said, or a call with its result, in full; undefined when AGY no longer has it. */
  textOf(item: Item): ItemText | undefined {
    if (item.kind === "message") return { args: [], text: item.post.text };
    const { id, by, step } = item;
    if (!this.#texts.has(id)) {
      const read = this.#source.reader.readStepText(by.conversationId, step.idx);
      const args = Object.entries(read?.args ?? {}).map(
        ([name, value]) => [name, safe(typeof value === "string" ? value : JSON.stringify(value, null, 2))] as const,
      );
      this.#texts.set(id, read && { args, text: safe(read.text) });
    }
    return this.#texts.get(id);
  }

  /** An agent's state can also change because time went by. */
  #stampOf(team: SwarmStatus): string {
    return [team.changedAt(), ...team.members.map(({ state }) => state)].join();
  }
}
