import { agySwarmBoardPath, agySwarmMembersPath, agySwarmPlanPath } from "../agy/files.ts";
import { HOST_JSON_BYTES, readJsonFile, type JsonRecord } from "../kit/json.ts";
import { changedAt, fileStamp } from "../state/files.ts";
import { firstLine } from "../text/lines.ts";
import { plainAgyLine } from "../text/plain.ts";
import { asRecord, entryFor, field, firstString, trimmedString } from "../values.ts";
import { Board, type BoardPost } from "./board.ts";
import { briefRecipient } from "./mentions.ts";
import { activityOf, SwarmStatus, type MemberRun, type MemberState, type SwarmMember } from "./status.ts";

type RunOf = (conversationId: string) => MemberRun | undefined;

/** Swarms somebody looked at stay in memory with their boards; more than these are read anew. */
const MAX_SWARMS = 4;
const MAX_TASK = 200;

/** What a JSON file of AGY's says. It is parsed again only when it changed. */
class JsonSource {
  readonly #file: string;
  #stamp: string | undefined;
  #value: JsonRecord | undefined;

  constructor(file: string) {
    this.#file = file;
  }

  read(): JsonRecord | undefined {
    const stamp = fileStamp(this.#file);
    if (stamp === this.#stamp) return this.#value;
    const read = readJsonFile(this.#file, HOST_JSON_BYTES);
    // One that AGY is writing is read whole at the next look.
    if (read.state === "unreadable") return this.#value;
    this.#stamp = stamp;
    this.#value = read.state === "read" ? read.value : undefined;
    return this.#value;
  }
}

/** Boards of early releases call these workers, and only their name says what they are. */
function roleOf(name: string, role: string | undefined): string {
  if (role && role !== "worker") return role;
  return /^(narrator|monitor)(?:-\d+)?$/.exec(name)?.[1] ?? role ?? "worker";
}

function isEnded({ killed, phase, desired_state }: JsonRecord): boolean {
  const words = [phase, desired_state].map((word) => trimmedString(word)?.toLowerCase() ?? "");
  return killed === true || words.some((word) => word === "killed" || word === "stopped");
}

/** AGY calls a member RUNNING until it ends it, also while it sleeps: what it does is told by its steps. */
function stateOf(entry: JsonRecord, run: MemberRun | undefined): MemberState {
  if (!isEnded(entry))
    return run?.state ?? (["mentions", "anything"].includes(String(entry.wake_mode)) ? "waiting" : "working");
  if (!run) return "ended";
  return run.state === "waiting" ? "done" : "stopped";
}

function briefed(name: string, posts: readonly BoardPost[]): string | undefined {
  const target = name.toLowerCase();
  const brief = posts.findLast(({ isBrief, text }) => isBrief && briefRecipient(text)?.toLowerCase() === target);
  return firstLine(brief?.text.slice(name.length + 1).replace(/^[\s:,.，：–—-]+/, ""), MAX_TASK);
}

class SwarmFolder {
  readonly #coordinatorId: string;
  readonly #roster: JsonSource;
  readonly #plan: JsonSource;
  readonly #board: Board;
  readonly #files: readonly string[];
  /** How those ended that are gone: they do nothing any more, and nobody has to look. */
  readonly #gone = new Map<string, MemberState>();

  constructor(coordinatorId: string, appDataDir: string) {
    const [roster, board] = [
      agySwarmMembersPath(coordinatorId, appDataDir),
      agySwarmBoardPath(coordinatorId, appDataDir),
    ];
    this.#coordinatorId = coordinatorId;
    this.#roster = new JsonSource(roster);
    this.#plan = new JsonSource(agySwarmPlanPath(coordinatorId, appDataDir));
    this.#board = new Board(board);
    this.#files = [roster, board];
  }

  read(runOf: RunOf, changedAtOf: (conversationIds: readonly string[]) => number): SwarmStatus | undefined {
    const roster = this.#roster.read();
    if (!roster) return undefined;
    this.#board.look();
    const members = Object.entries(asRecord(roster.members)).flatMap(([name, raw]) => this.#member(name, raw, runOf));
    const title = plainAgyLine(trimmedString(roster.title) ?? "", 120);
    const ids = members.map(({ conversationId }) => conversationId);
    return new SwarmStatus(this.#coordinatorId, title, members, this.#board.posts, () =>
      Math.max(...this.#files.map(changedAt), changedAtOf(ids)),
    );
  }

  #member(called: string, raw: unknown, runOf: RunOf): SwarmMember[] {
    const entry = asRecord(raw);
    const conversationId = firstString(entry.conversation_id, entry.conversationId);
    if (!conversationId) return [];
    const isCoordinator = called.toLowerCase() === "coordinator" || conversationId === this.#coordinatorId;
    const role = isCoordinator ? "coordinator" : roleOf(called, trimmedString(entry.role)?.toLowerCase());
    const name = plainAgyLine(called, 80);
    const planned = trimmedString(asRecord(this.#plan.read()?.tasks)[called]);
    const model = firstString(entry.model, entry.applied_model);
    const task = firstLine(planned, MAX_TASK) ?? briefed(called, this.#board.posts);
    const isGone = isEnded(entry);
    const run = this.#gone.has(conversationId) ? undefined : runOf(conversationId);
    const state = this.#gone.get(conversationId) ?? stateOf(entry, run);
    if (isGone && run) this.#gone.set(conversationId, state);
    return [
      {
        name,
        conversationId,
        role: plainAgyLine(role, 60),
        state,
        ...field("model", model && plainAgyLine(model, 80)),
        ...field("task", task && plainAgyLine(task)),
        ...(run && !isGone ? activityOf(run) : {}),
      },
    ];
  }
}

export class SwarmReader {
  readonly #appDataDir: string;
  /** The ones used last come last. */
  readonly #folders = new Map<string, SwarmFolder>();

  constructor(appDataDir: string) {
    this.#appDataDir = appDataDir;
  }

  read(
    coordinatorId: string,
    runOf: RunOf = () => undefined,
    changedAtOf: (conversationIds: readonly string[]) => number = () => 0,
  ): SwarmStatus | undefined {
    if (!coordinatorId) return undefined;
    const folder = entryFor(this.#folders, coordinatorId, () => new SwarmFolder(coordinatorId, this.#appDataDir));
    this.#folders.delete(coordinatorId);
    const status = folder.read(runOf, changedAtOf);
    if (status) this.#folders.set(coordinatorId, folder);
    const [oldest] = this.#folders.keys();
    if (oldest !== undefined && this.#folders.size > MAX_SWARMS) this.#folders.delete(oldest);
    return status;
  }
}
