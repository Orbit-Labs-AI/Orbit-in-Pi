export interface SwarmMember {
  readonly name: string;
  readonly conversationId: string;
  readonly role: string;
  /** `working`, `waiting`, `stopped`, `killed`, or a word of AGY's that nobody here knows. */
  readonly phase: string;
  readonly model?: string;
}

interface SwarmCounts {
  readonly working: number;
  readonly waiting: number;
  readonly killed: number;
  readonly live: number;
}

const AT_WORK = ["working", "waiting", "running"];

/** How many members do what; entries of early releases mark a killed one with a field of its own. */
export function countMembers(members: readonly { phase?: string; killed?: boolean }[]): SwarmCounts {
  const phases = members.map(({ phase = "", killed }) => (killed ? "killed" : phase.trim().toLowerCase()));
  const count = (...wanted: string[]): number => phases.filter((phase) => wanted.includes(phase)).length;
  const killed = count("killed");
  return { working: count("working", "running"), waiting: count("waiting"), killed, live: phases.length - killed };
}

/** A Swarm at one moment: its coordinator, which is an AGY conversation, and the workers it started. */
export class SwarmStatus {
  readonly coordinatorId: string;
  readonly title: string;
  readonly members: readonly SwarmMember[];
  /** The number of the newest message on its board. */
  readonly boardHead: number;

  constructor(coordinatorId: string, title: string, members: readonly SwarmMember[], boardHead: number) {
    this.coordinatorId = coordinatorId;
    this.title = title;
    this.members = members;
    this.boardHead = boardHead;
  }

  get name(): string {
    return this.title || this.coordinatorId.slice(0, 8);
  }

  get counts(): SwarmCounts {
    return countMembers(this.members);
  }

  get workers(): SwarmMember[] {
    return this.members.filter(
      ({ role, name, conversationId }) =>
        role !== "coordinator" && name.toLowerCase() !== "coordinator" && conversationId !== this.coordinatorId,
    );
  }

  get hasLiveWorkers(): boolean {
    return this.workers.some(({ phase }) => AT_WORK.includes(phase));
  }

  /** Whether it is over, and not just about to start. */
  get isSettled(): boolean {
    if (!this.members.length) return false;
    return this.workers.length ? !this.hasLiveWorkers : this.counts.live === 0;
  }
}
