import { PATH_ARGUMENTS, toolSummary } from "../acp/tool-details.ts";
import { bridgeTool } from "../agy/bridge-names.ts";
import type { JsonRecord } from "../kit/json.ts";
import { firstLine } from "../text/lines.ts";
import { plainAgyLine } from "../text/plain.ts";
import { field, firstField, jsonObject } from "../values.ts";
import { blob, decode, type ProtoMessage } from "./protobuf.ts";
import { isFinished, stateOf, STEP, toolResultOf, type StepState } from "./rows.ts";
import type { SqliteDatabase, SqliteRow } from "./sqlite.ts";

interface CallRef {
  readonly id: string;
  readonly name: string;
}

/** What an agent did in one step, as far as a person reads it. */
export interface AgentStep {
  readonly idx: number;
  /** `answer` has words, calls of tools or both; `input` is anything that makes the agent go on. */
  readonly kind: "tool" | "answer" | "input" | "error";
  readonly state: StepState;
  readonly at: number;
  /** When it came into its state. */
  readonly since: number;
  readonly name: string;
  readonly callId: string;
  /** What the tool does, or the first line of the words. */
  readonly about: string;
  readonly path?: string;
  readonly calls: readonly CallRef[];
  /** A command that runs until somebody ends it, such as a server. */
  readonly isDaemon: boolean;
}

export interface StepText {
  readonly args?: JsonRecord;
  readonly text: string;
}

const COLUMNS = "idx, step_type, status, metadata, step_payload AS payload, error_details AS error";

/** The arguments as AGY's model wrote them, else the pairs of names and texts AGY keeps beside the result. */
function argumentsOf(call: ProtoMessage, made: ProtoMessage): JsonRecord {
  return (
    jsonObject(call.text(3)) ??
    Object.fromEntries(made.messages(1).map((pair) => [pair.text(1), pair.text(2)] as const))
  );
}

const nameOf = (call: ProtoMessage): string => plainAgyLine(bridgeTool(call.text(2)) ?? call.text(2), 80);

const errorOf = (row: SqliteRow, payload: ProtoMessage): string => {
  const details = decode(blob(row.error));
  const stopped = payload.message(24).message(3);
  return details.text(2) || [stopped.text(2), stopped.text(6)].filter(Boolean).join(" · ");
};

const NOTHING = { name: "", callId: "", about: "", calls: [], isDaemon: false } as const;

function contentOf(row: SqliteRow, metadata: ProtoMessage, payload: ProtoMessage): Partial<AgentStep> | undefined {
  switch (row.step_type) {
    case STEP.toolCall: {
      const call = metadata.message(4);
      const args = argumentsOf(call, payload.message(140));
      const name = nameOf(call) || "tool";
      const about = plainAgyLine(toolSummary(name, args) ?? "");
      const isDaemon = String(args.IsDaemon) === "true";
      return {
        kind: "tool",
        name,
        callId: call.text(1),
        about,
        isDaemon,
        ...field("path", firstField(args, PATH_ARGUMENTS)),
      };
    }
    case STEP.answer: {
      const answer = payload.message(20);
      const calls = answer.messages(7).map((call) => ({ id: call.text(1), name: nameOf(call) }));
      return { kind: "answer", about: plainAgyLine(firstLine(answer.text(1)) ?? ""), calls };
    }
    case STEP.modelError:
      return { kind: "error", about: plainAgyLine(errorOf(row, payload)) };
    case STEP.mail:
      // A card a hook adds to the screen says nothing to the agent, which goes on sleeping.
      return payload.message(114).text(1) ? { kind: "input" } : undefined;
    default:
      return { kind: "input" };
  }
}

function stepOf(row: SqliteRow): AgentStep | undefined {
  const metadata = decode(blob(row.metadata));
  const content = contentOf(row, metadata, decode(blob(row.payload)));
  if (!content) return undefined;
  const at = metadata.milliseconds(1) ?? 0;
  const since = metadata.message(26).messages(1).at(-1)?.milliseconds(2) ?? at;
  return { ...NOTHING, kind: "input", idx: Number(row.idx), state: stateOf(row), at, since, ...content };
}

/** The steps of an agent. A finished one is read once; one that runs is looked at again, wherever it stands. */
export class AgentSteps {
  readonly #db: SqliteDatabase;
  readonly #steps = new Map<number, AgentStep>();
  #all: readonly AgentStep[] = [];
  #running: number[] = [];
  #last = -1;

  constructor(db: SqliteDatabase) {
    this.#db = db;
  }

  get all(): readonly AgentStep[] {
    return this.#all;
  }

  refresh(): void {
    const newest = Number(this.#db.prepare("SELECT max(idx) AS newest FROM steps").all()[0]?.newest ?? -1);
    // AGY rewound the conversation, and numbers the steps anew from there.
    if (newest < this.#last) {
      this.#steps.clear();
      this.#running = [];
      this.#last = -1;
    }
    const again = this.#running.map(() => "?").join();
    const query = `SELECT ${COLUMNS} FROM steps WHERE idx > ? OR idx IN (${again}) ORDER BY idx ASC`;
    const rows = this.#db.prepare(query).all(this.#last, ...this.#running);
    this.#running = rows.flatMap((row) => (isFinished(row) ? [] : [Number(row.idx)]));
    for (const row of rows) {
      const step = stepOf(row);
      this.#last = Math.max(this.#last, Number(row.idx));
      if (step) this.#steps.set(step.idx, step);
    }
    this.#all = [...this.#steps.values()];
  }

  textOf(idx: number): StepText | undefined {
    const [row] = this.#db.prepare(`SELECT ${COLUMNS} FROM steps WHERE idx = ?`).all(idx);
    if (!row) return undefined;
    const [call, payload] = [decode(blob(row.metadata)).message(4), decode(blob(row.payload))];
    const made = payload.message(140);
    const text = toolResultOf(made) || payload.message(20).text(1) || errorOf(row, payload);
    return row.step_type === STEP.toolCall ? { args: argumentsOf(call, made), text } : { text };
  }
}
