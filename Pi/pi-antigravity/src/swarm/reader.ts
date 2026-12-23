import { agySwarmBoardPath, agySwarmMembersPath } from "../agy/files.ts";
import { HOST_JSON_BYTES, readJsonFile } from "../kit/json.ts";
import { fileStamp } from "../state/files.ts";
import { plainAgyLine } from "../text/plain.ts";
import { asRecord, entryFor, firstString, trimmedString } from "../values.ts";
import { BoardTail } from "./board.ts";
import { SwarmStatus, type SwarmMember } from "./status.ts";

interface Roster {
  readonly title: string;
  readonly members: readonly SwarmMember[];
}

/** AGY calls a member RUNNING also while it only waits to be woken. */
function phaseOf(entry: Record<string, unknown>): string {
  const phase = trimmedString(entry.phase)?.toLowerCase() ?? "stopped";
  if (entry.killed === true) return "killed";
  if (phase !== "running") return phase;
  return ["mentions", "anything"].includes(trimmedString(entry.wake_mode)?.toLowerCase() ?? "") ? "waiting" : "working";
}

function memberOf(name: string, raw: unknown, coordinatorId: string): SwarmMember[] {
  const entry = asRecord(raw);
  const conversationId = firstString(entry.conversation_id, entry.conversationId);
  if (!conversationId) return [];
  const isCoordinator = name.toLowerCase() === "coordinator" || conversationId === coordinatorId;
  const role = trimmedString(entry.role)?.toLowerCase() ?? (isCoordinator ? "coordinator" : "worker");
  const model = firstString(entry.model, entry.applied_model);
  return [
    {
      name: plainAgyLine(name, 80),
      conversationId,
      role: plainAgyLine(role, 60),
      phase: plainAgyLine(phaseOf(entry), 40),
      ...(model ? { model: plainAgyLine(model, 80) } : {}),
    },
  ];
}

function readRoster(file: string, coordinatorId: string): Roster | undefined {
  const read = readJsonFile(file, HOST_JSON_BYTES);
  if (read.state !== "read") return undefined;
  const { title, members } = read.value;
  return {
    title: plainAgyLine(trimmedString(title) ?? "", 120),
    members: Object.entries(asRecord(members)).flatMap(([name, entry]) => memberOf(name, entry, coordinatorId)),
  };
}

/** The Swarms in an account's data folder. A roster is parsed again only when its file changed. */
export class SwarmReader {
  readonly #appDataDir: string;
  readonly #boards = new Map<string, BoardTail>();
  readonly #rosters = new Map<string, { stamp: string; roster: Roster | undefined }>();

  constructor(appDataDir: string) {
    this.#appDataDir = appDataDir;
  }

  read(coordinatorId: string): SwarmStatus | undefined {
    const roster = coordinatorId ? this.#roster(coordinatorId) : undefined;
    if (!roster) return undefined;
    const board = entryFor(this.#boards, coordinatorId, () => new BoardTail());
    const head = board.read(agySwarmBoardPath(coordinatorId, this.#appDataDir));
    return new SwarmStatus(coordinatorId, roster.title, roster.members, head);
  }

  #roster(coordinatorId: string): Roster | undefined {
    const file = agySwarmMembersPath(coordinatorId, this.#appDataDir);
    const stamp = fileStamp(file);
    const known = this.#rosters.get(coordinatorId);
    if (known?.stamp === stamp) return known.roster;
    const roster = stamp ? readRoster(file, coordinatorId) : undefined;
    this.#rosters.set(coordinatorId, { stamp, roster });
    return roster;
  }
}
