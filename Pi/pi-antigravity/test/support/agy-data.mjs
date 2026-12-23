import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Synthetic telemetry uses the table layout of AGY 1.5.30 to 1.6.1. */
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))",
  "CREATE TABLE IF NOT EXISTS steps (idx integer, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, error_details blob, permissions blob, task_details blob, render_info blob, step_payload blob, step_format integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))",
];

const PROMPT = 14;
const ANSWER = 15;
const COMPACTION = 23;
const TOOL_CALL = 132;
export const RUNNING = 2;
const DONE = 3;
export const FAILED = 4;

function varint(value) {
  let rest = BigInt.asUintN(64, BigInt(value));
  const bytes = [];
  while (rest > 0x7fn) {
    bytes.push(Number((rest & 0x7fn) | 0x80n));
    rest >>= 7n;
  }
  return Buffer.from([...bytes, Number(rest)]);
}

const number = (field, value) => Buffer.concat([varint(field << 3), varint(value)]);

const bytes = (field, value) => {
  const content = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.concat([value].flat());
  return Buffer.concat([varint((field << 3) | 2), varint(content.length), content]);
};

/** A `Timestamp` or a `Duration`. */
const time = (field, ms) => bytes(field, [number(1, Math.floor(ms / 1000)), number(2, Math.round((ms % 1000) * 1e6))]);

const optional = (value, make) => (value === undefined ? [] : [make(value)]);

let bots = 0;

/**
 * A request to the model, as a step and as what AGY notes beside it. `slug`, `label`, `ttftMs`, `streamMs` and
 * `contextLimit` stand only there.
 */
export function answer(tokens = {}) {
  const { input = 100, output = 20, reasoning = 0, cacheRead = 0, model = 1535, status = DONE, type = ANSWER } = tokens;
  const { slug, label, ttftMs, streamMs, contextLimit, startedAt = Date.UTC(2026, 11, 24), endedAt } = tokens;
  const bot = `bot-${++bots}`;
  const usage = [number(1, model), number(2, input), number(3, output), number(5, cacheRead)];
  const generation = [
    number(3, model),
    bytes(4, bytes(7, bot)),
    ...optional(slug, (value) => bytes(19, value)),
    ...optional(label, (value) => bytes(21, value)),
    ...optional(ttftMs, (value) => time(11, value)),
    ...optional(streamMs, (value) => time(12, value)),
    ...optional(contextLimit, (value) => bytes(9, bytes(10, number(4, value)))),
  ];
  return {
    type,
    status,
    metadata: Buffer.concat([
      time(1, startedAt),
      ...optional(endedAt, (value) => time(7, value)),
      bytes(9, [...usage, bytes(7, bot), number(9, reasoning)]),
    ]),
    ...(slug === undefined ? {} : { generation: bytes(1, generation) }),
  };
}

/** AGY compacts the conversation by itself. */
export const compaction = (tokens) => answer({ ...tokens, type: COMPACTION });

export const prompt = (status = DONE) => ({ type: PROMPT, status });

export const toolCall = (status = DONE) => ({ type: TOOL_CALL, status });

/** A call that starts another conversation: its name in the metadata, its role in the arguments, the child in the result. */
export function subagent(childId, { role, tool = "invoke_subagent", status = DONE } = {}) {
  const result = `Created the following subagent:\n{\n  "conversationId":  "${childId}",\n  "workspaceUris":  []\n}`;
  const pairs = role ? [bytes(1, [bytes(1, "Role"), bytes(2, role)])] : [];
  return {
    type: TOOL_CALL,
    status,
    metadata: bytes(4, [bytes(1, "call"), bytes(2, tool), bytes(3, "{}")]),
    ...(status === DONE ? { payload: bytes(140, [...pairs, bytes(2, bytes(1, result))]) } : {}),
  };
}

/** The databases of an account, written as agy does. */
export class AgyData {
  constructor(appDataDir) {
    this.appDataDir = appDataDir;
  }

  file(conversationId) {
    return join(this.appDataDir, "conversations", `${conversationId}.db`);
  }

  /** Adds steps at the end, or puts one that has an `idx` in its place. Returns the last one's index. */
  write(conversationId, ...rows) {
    const file = this.file(conversationId);
    mkdirSync(dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    for (const sql of SCHEMA) db.exec(sql);
    const next = () => Number(db.prepare("SELECT coalesce(max(idx), -1) + 1 AS next FROM steps").get().next);
    let last = -1;
    for (const { idx = next(), type, status, metadata = null, payload = null, generation } of rows) {
      last = idx;
      db.prepare(
        "INSERT OR REPLACE INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)",
      ).run(idx, type, status, metadata, payload);
      if (generation)
        db.prepare("INSERT INTO gen_metadata (idx, data) SELECT coalesce(max(idx), -1) + 1, ? FROM gen_metadata").run(
          generation,
        );
    }
    db.close();
    return last;
  }

  /** A fork begins with copies of the steps it was made from. */
  copy(from, to) {
    if (existsSync(this.file(from))) copyFileSync(this.file(from), this.file(to));
  }

  /** What AGY keeps of a Swarm: its members by name, and the messages on its board. */
  swarm(coordinatorId, members, { title = "Audit", messages = 1 } = {}) {
    const folder = join(this.appDataDir, "brain", coordinatorId, ".system_generated", "swarm");
    mkdirSync(folder, { recursive: true });
    const coordinator = { conversation_id: coordinatorId, role: "coordinator", phase: "RUNNING" };
    writeFileSync(
      join(folder, "board.jsonl"),
      Array.from({ length: messages }, (_, i) => `{"seq":${i + 1}}\n`).join(""),
    );
    writeFileSync(join(folder, "members.json"), JSON.stringify({ title, members: { coordinator, ...members } }));
  }

  /** Takes the steps after one away, as AGY does when it rewinds a conversation. */
  truncate(conversationId, afterStep) {
    const db = new DatabaseSync(this.file(conversationId));
    db.prepare("DELETE FROM steps WHERE idx > ?").run(afterStep);
    db.close();
  }
}
