import type { AgentNode } from "../protocol/snapshot.ts";
import { hasUsage, subtractTotals, type Totals } from "../usage/totals.ts";
import type { SessionAgent } from "./session-agent.ts";

interface Member {
  readonly node: AgentNode;
  readonly exact: boolean;
  readonly accounted: boolean;
}

function amounts({ input, output, cacheRead, cacheWrite, cost }: Totals): string {
  return [input, output, cacheRead, cacheWrite, cost].join(":");
}

/** A session file is cumulative. A tool, bridge or linked run describes an invocation. */
class Invocations<T extends Member> {
  readonly #members = new Set<T>();
  last: T | undefined;
  linked = false;
  #matches: Map<string, number> | undefined;

  add(member: T): void {
    this.#members.add(member);
    this.last = member;
  }

  remaining(session: SessionAgent): SessionAgent | undefined {
    if (this.linked) return undefined;
    if (this.#members.size <= 1) return session;
    const tokens = { ...session.tokens };
    let { requests, turns } = session;
    for (const member of this.#members) {
      if (member.exact) return undefined;
      if (member === this.last || (member.accounted && !member.node.nativeIncluded)) continue;
      subtractTotals(tokens, member.node.tokens);
      requests -= member.node.requests;
      turns -= member.node.turns;
    }
    return { ...session, tokens, requests: Math.max(0, requests), turns: Math.max(0, turns), nativeIncluded: false };
  }

  /** Matching numbers suggest overlap, not identity. Each invocation can explain at most one linked run. */
  overlaps(tokens: Totals): boolean {
    if (!hasUsage(tokens)) return false;
    if (!this.#matches) {
      this.#matches = new Map();
      for (const { node } of this.#members) {
        const key = amounts(node.tokens);
        this.#matches.set(key, (this.#matches.get(key) ?? 0) + 1);
      }
    }
    const key = amounts(tokens);
    const left = this.#matches.get(key) ?? 0;
    if (!left) return false;
    this.#matches.set(key, left - 1);
    return true;
  }
}

/** A result may name only a path, while its linked report names only a session id. The file header joins the two. */
export class SessionClaims<T extends Member> {
  readonly #ids = new Map<string, Invocations<T>>();
  readonly #files = new Map<string, Invocations<T>>();

  constructor(sessions: readonly SessionAgent[], linked: readonly SessionAgent[]) {
    for (const session of sessions) this.#group(session.sessionId, session.sessionFile);
    for (const run of linked) this.#group(run.sessionId, run.sessionFile).linked = true;
  }

  note(member: T, id: string | null, file: string | null): void {
    if (id || file) this.#group(id, file).add(member);
  }

  find(id: string | null, file: string | null): Invocations<T> | undefined {
    return (id ? this.#ids.get(id) : undefined) ?? (file ? this.#files.get(file) : undefined);
  }

  #group(id: string | null, file: string | null): Invocations<T> {
    const group = this.find(id, file) ?? new Invocations<T>();
    if (id) this.#ids.set(id, group);
    if (file) this.#files.set(file, group);
    return group;
  }
}
