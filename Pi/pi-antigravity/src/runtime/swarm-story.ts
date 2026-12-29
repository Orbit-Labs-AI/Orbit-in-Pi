import { SWARM_TOOLS } from "../acp/tool-calls.ts";
import {
  AGY_ENTRY_TYPE,
  type AgentMessageEvent,
  type AgentWork,
  type AgyEvent,
  type CallLine,
  type Speaker,
  type ToolCallsEvent,
} from "../entries.ts";
import type { BoardPost } from "../swarm/board.ts";
import { isBusy, type SwarmMember, type SwarmStatus } from "../swarm/status.ts";
import type { AgentStep, StepText } from "../telemetry/agent-steps.ts";
import { asRecord, asString, field, finiteNumber, trimmedString } from "../values.ts";

const MAX_CALLS = 200;
/** What these do is a message itself, or the wait for one. */
const TALKS = new Set([...SWARM_TOOLS, "invoke_subagent"]);
/** AGY writes the time of a message without the parts of a second. */
const SECOND_MS = 999;

interface StoryOptions {
  readonly stepsOf: (conversationId: string) => readonly AgentStep[];
  readonly textOf: (conversationId: string, step: number) => StepText | undefined;
  readonly write: (event: AgyEvent) => void;
}

type News = (AgentMessageEvent | ToolCallsEvent) & { readonly timestamp: number };

interface StoredEntry {
  readonly type: string;
  readonly timestamp: string;
  readonly customType?: string;
  readonly data?: unknown;
}

export const speakerOf = ({ name, role, model, task, conversationId }: SwarmMember): Speaker => ({
  name,
  role,
  conversationId,
  ...field("model", model),
  ...field("task", task),
});

const isOpen = ({ state }: AgentStep): boolean => state === "running" || state === "asking";

function callLine({ name, about, state, path }: AgentStep): CallLine {
  const told = { running: "running", asking: "running", done: "done", failed: "failed", cancelled: "failed" } as const;
  return { name, state: told[state], ...field("about", about), ...field("path", path) };
}

/** Tells in the chat what a team says and does, each thing once: how far it is stands in the session's own entries. */
export class SwarmStory {
  readonly #options: StoryOptions;
  /** The last message of each board, and the last step of each agent. */
  readonly #posts = new Map<string, number>();
  readonly #steps = new Map<string, number>();
  readonly #started = new Set<string>();
  readonly #known = new Set<string>();
  readonly #over = new Set<string>();
  /** What a team did before it is told only when the session knows the team: else it is an old story. */
  readonly #since: number;

  constructor(options: StoryOptions, entries: readonly StoredEntry[]) {
    this.#options = options;
    this.#since = Date.parse(entries.findLast(({ type }) => type === "message")?.timestamp ?? "") || 0;
    for (const { customType, data } of entries) if (customType === AGY_ENTRY_TYPE) this.#recall(asRecord(data));
  }

  /** What is new since the last time; with `isLast` also what agents are in the middle of. */
  tell(team: SwarmStatus, { isLast = false } = {}): void {
    const news = [
      ...team.posts.flatMap((post) => this.#post(team, post)),
      ...team.workers.flatMap((agent) => this.#start(team, agent)),
      ...team.workers.flatMap((agent) => (isLast || !isBusy(agent) ? this.#rest(team, agent, isLast) : [])),
    ];
    if (!news.length) return;
    this.#over.delete(team.coordinatorId);
    for (const event of news.sort((a, b) => a.timestamp - b.timestamp)) this.#options.write(event);
  }

  end(team: SwarmStatus, isCutOff: boolean): void {
    const { coordinatorId: id, title, members, posts } = team;
    if (!this.#posts.has(id) || this.#over.has(id)) return;
    this.#over.add(id);
    const [began, ended] = [posts[0]?.at, team.changedAt()];
    const isAtWork = members.some((member) => member.conversationId !== id && isBusy(member));
    this.#options.write({
      kind: "swarm_activity",
      timestamp: Date.now(),
      team: id,
      swarmMembers: team.atEnd().members.map((member) => ({
        ...speakerOf(member),
        role: member.role,
        phase: member.state,
      })),
      messages: posts.length,
      ...field("swarmTitle", title),
      ...field("isCutOff", isCutOff && isAtWork),
      ...field("durationMs", began && Math.max(0, ended - began)),
    });
  }

  #recall({ kind, from, step, team, seq, starts }: Record<string, unknown>): void {
    const [id, conversation, started] = [asString(team), asString(asRecord(from).conversationId), asString(starts)];
    const note = (told: Map<string, number>, key: string | undefined, at: number | undefined): void => {
      if (key && at !== undefined) told.set(key, Math.max(at, told.get(key) ?? 0));
    };
    note(this.#posts, id, finiteNumber(seq));
    note(this.#steps, conversation, finiteNumber(step));
    if (started) this.#started.add(started);
    if (!id) return;
    this.#known.add(id);
    if (kind === "swarm_activity") this.#over.add(id);
    else this.#over.delete(id);
  }

  #isOld({ coordinatorId }: SwarmStatus, at: number): boolean {
    return at > 0 && at < this.#since && !this.#known.has(coordinatorId);
  }

  #post(team: SwarmStatus, post: BoardPost): News[] {
    const { coordinatorId: board } = team;
    const { seq, text, at, isBrief, author: name } = post;
    if (seq <= (this.#posts.get(board) ?? -1)) return [];
    this.#posts.set(board, seq);
    const until = at ? at + SECOND_MS : Number.POSITIVE_INFINITY;
    if (this.#isOld(team, until)) return [];
    const author = team.memberNamed(name);
    return [
      {
        kind: "agent_message",
        timestamp: at || Date.now(),
        from: author ? speakerOf(author) : { name: name || "unidentified agent" },
        to: team.recipientsOf(post),
        text,
        seq,
        ...field("isBrief", isBrief),
        ...(author ? this.#workOf(team, author, this.#untold(author, until)) : {}),
        team: board,
      },
    ];
  }

  /** The task a subagent starts with; that of a Swarm's worker stands on the board. */
  #start(team: SwarmStatus, { name, conversationId, startedBy }: SwarmMember): News[] {
    if (!startedBy || this.#started.has(conversationId)) return [];
    this.#started.add(conversationId);
    const { agent, step } = startedBy;
    const at = this.#options.stepsOf(agent.conversationId).find(({ idx }) => idx === step)?.at || Date.now();
    const text = trimmedString(this.#options.textOf(agent.conversationId, step)?.args?.Prompt);
    if (!text || this.#isOld(team, at)) return [];
    return [
      {
        kind: "agent_message",
        timestamp: at,
        from: speakerOf(agent),
        to: [name],
        text,
        isBrief: true,
        starts: conversationId,
        ...this.#workOf(team, agent, this.#untold(agent, at)),
        team: team.coordinatorId,
      },
    ];
  }

  #rest(team: SwarmStatus, agent: SwarmMember, isLast: boolean): News[] {
    const { state, doing = "", startedBy } = agent;
    const steps = this.#untold(agent, Number.POSITIVE_INFINITY, isLast);
    const last = steps.at(-1);
    const work = this.#workOf(team, agent, steps);
    if (!last || this.#isOld(team, last.at)) return [];
    const ended = {
      ...work,
      ...(["done", "stopped", "failed"].includes(state) ? { state } : {}),
      ...field("reason", state === "failed" && doing),
      team: team.coordinatorId,
    };
    const from = speakerOf(agent);
    const words = steps.findLast(({ kind, about, calls }) => kind === "answer" && about && !calls.length);
    const text = words && this.#options.textOf(agent.conversationId, words.idx)?.text;
    if (text) {
      const to = startedBy ? [startedBy.agent.name] : [];
      return [{ kind: "agent_message", timestamp: last.at, from, to, text, ...ended }];
    }
    return work.calls || ended.reason ? [{ kind: "tool_calls", timestamp: last.at, from, ...ended }] : [];
  }

  /** Steps nobody was told of. What runs at their end waits; a server or a long command before that is told as it is. */
  #untold({ conversationId }: SwarmMember, until: number, isLast = false): AgentStep[] {
    const told = this.#steps.get(conversationId) ?? -1;
    const steps = this.#options.stepsOf(conversationId).filter(({ idx, at }) => idx > told && at <= until);
    // A running call can be shown as such. A partial answer would hide the full one at the same step on resume.
    const through = steps.findLastIndex((step) => !isOpen(step) || (isLast && step.kind === "tool"));
    return steps.slice(0, through + 1);
  }

  /** The calls among these steps, which count as told now. What the coordinator does stands in Pi's own reply. */
  #workOf(team: SwarmStatus, { conversationId }: SwarmMember, steps: readonly AgentStep[]): AgentWork {
    const last = steps.at(-1);
    if (!last || conversationId === team.coordinatorId) return {};
    this.#steps.set(conversationId, last.idx);
    const calls = steps.filter(({ kind, name, at }) => kind === "tool" && !TALKS.has(name) && !this.#isOld(team, at));
    return {
      step: last.idx,
      ...(calls.length ? { calls: calls.slice(-MAX_CALLS).map(callLine) } : {}),
      ...field("earlier", Math.max(0, calls.length - MAX_CALLS)),
    };
  }
}
