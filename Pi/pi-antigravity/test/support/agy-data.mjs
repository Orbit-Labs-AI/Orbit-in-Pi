import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Synthetic telemetry uses the table layout of AGY 1.5.30 to 1.6.1. */
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))",
  "CREATE TABLE IF NOT EXISTS steps (idx integer, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, error_details blob, permissions blob, task_details blob, render_info blob, step_payload blob, step_format integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))",
];

const PROMPT = 14;
const ANSWER = 15;
const MODEL_ERROR = 17;
const COMPACTION = 23;
const MAIL = 101;
const TOOL_CALL = 132;
export const RUNNING = 2;
const DONE = 3;
export const FAILED = 4;
export const CANCELED = 6;
export const ERROR = 7;
export const GENERATING = 8;
export const ASKING = 9;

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

export const prompt = (status = DONE, text = "") => ({ type: PROMPT, status, payload: bytes(19, bytes(2, text)) });

export const toolCall = (status = DONE) => ({ type: TOOL_CALL, status });

let calls = 0;

/** A call of a tool: `since` is when it came into its status. */
export const callOf = (name, args = {}, id = `call_${++calls}`) => ({ id, name, args });

const callFields = ({ id, name, args }) => [bytes(1, id), bytes(2, name), bytes(3, JSON.stringify(args))];

const history = (status, since) => bytes(26, bytes(1, [number(1, status), time(2, since)]));

/** The step of a call, with its result or its error, as AGY 1.6.4 stores it. */
export function ownTool(call, { status = DONE, result = "", error, at = Date.now(), since = at } = {}) {
  const pairs = Object.entries(call.args).map(([key, value]) => bytes(1, [bytes(1, key), bytes(2, String(value))]));
  return {
    type: TOOL_CALL,
    status,
    metadata: Buffer.concat([time(1, at), bytes(4, callFields(call)), history(status, since)]),
    payload: bytes(140, [...pairs, bytes(2, bytes(1, result))]),
    ...(error === undefined ? {} : { error: bytes(2, error) }),
  };
}

/** What an agent's model answers: words, calls of tools, or both. */
export function speaks(text, made = [], { at = Date.now(), status = DONE, ...tokens } = {}) {
  const { metadata, ...step } = answer({ startedAt: at, status, ...tokens });
  return {
    ...step,
    metadata: Buffer.concat([metadata, history(status, at)]),
    payload: bytes(20, [...(text ? [bytes(1, text)] : []), ...made.map((call) => bytes(7, callFields(call)))]),
  };
}

/** A message another agent or AGY itself put into the conversation; it wakes the agent. */
export const mail = (text, at = Date.now()) => ({
  type: MAIL,
  status: DONE,
  metadata: time(1, at),
  payload: bytes(114, bytes(1, text)),
});

export const modelError = (text, at = Date.now()) => ({
  type: MODEL_ERROR,
  status: DONE,
  metadata: time(1, at),
  payload: bytes(24, bytes(3, [bytes(2, text), bytes(6, "RESOURCE_EXHAUSTED")])),
});

/** A call that starts another conversation: its name in the metadata, its role in the arguments, the child in the result. */
export function subagent(childId, { role, prompt: asked, at, tool = "invoke_subagent", status = DONE } = {}) {
  const result = `Created the following subagent:\n{\n  "conversationId":  "${childId}",\n  "workspaceUris":  []\n}`;
  const args = Object.fromEntries(Object.entries({ Role: role, Prompt: asked }).filter(([, value]) => value));
  const pairs = Object.entries(args).map(([name, value]) => bytes(1, [bytes(1, name), bytes(2, value)]));
  return {
    type: TOOL_CALL,
    status,
    metadata: Buffer.concat([
      ...optional(at, (ms) => time(1, ms)),
      bytes(4, [bytes(1, "call"), bytes(2, tool), bytes(3, JSON.stringify(args))]),
    ]),
    ...(status === DONE ? { payload: bytes(140, [...pairs, bytes(2, bytes(1, result))]) } : {}),
  };
}

/** AGY writes the times on a board in the zone of its machine, and without naming it. */
function boardTime(ms) {
  const time = new Date(ms);
  return new Date(ms - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace("T", " ");
}

/** As AGY keeps its databases: who reads one never stands in the way of who writes it. */
function open(file) {
  const db = new DatabaseSync(file, { timeout: 5_000 });
  db.exec("PRAGMA journal_mode = WAL");
  return db;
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
    const db = open(file);
    for (const sql of SCHEMA) db.exec(sql);
    // At once, as whoever sees a step here also finds its model: AGY has noted it before it tells of the step.
    db.exec("BEGIN IMMEDIATE");
    const next = () => Number(db.prepare("SELECT coalesce(max(idx), -1) + 1 AS next FROM steps").get().next);
    let last = -1;
    for (const { idx = next(), type, status, metadata = null, payload = null, error = null, generation } of rows) {
      last = idx;
      db.prepare(
        "INSERT OR REPLACE INTO steps (idx, step_type, status, metadata, step_payload, error_details) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(idx, type, status, metadata, payload, error);
      if (generation)
        db.prepare("INSERT INTO gen_metadata (idx, data) SELECT coalesce(max(idx), -1) + 1, ? FROM gen_metadata").run(
          generation,
        );
    }
    db.exec("COMMIT");
    db.close();
    return last;
  }

  /** A fork begins with copies of the steps it was made from, under the same numbers. */
  copy(from, to) {
    if (!existsSync(this.file(from))) return;
    const db = open(this.file(from));
    // The file alone lacks what still stands in its log.
    db.prepare("VACUUM INTO ?").run(this.file(to));
    db.close();
  }

  /** What AGY keeps of a Swarm: its members by name, and the tasks its coordinator planned. The board stays as it is. */
  swarm(coordinatorId, members, { title = "Audit", plan } = {}) {
    const folder = this.swarmFolder(coordinatorId);
    mkdirSync(folder, { recursive: true });
    const coordinator = { conversation_id: coordinatorId, role: "coordinator", phase: "RUNNING" };
    writeFileSync(join(folder, "members.json"), JSON.stringify({ title, members: { coordinator, ...members } }));
    if (plan) writeFileSync(join(folder, "plan.json"), JSON.stringify({ tasks: plan }));
  }

  /** The coordinators there are, by their conversations. */
  swarms() {
    const folder = join(this.appDataDir, "brain");
    return existsSync(folder) ? readdirSync(folder) : [];
  }

  swarmFolder(coordinatorId) {
    return join(this.appDataDir, "brain", coordinatorId, ".system_generated", "swarm");
  }

  /** Adds messages to a Swarm's board; the numbers go on where the board ends. Returns the last one. */
  post(coordinatorId, ...posts) {
    const file = join(this.swarmFolder(coordinatorId), "board.jsonl");
    mkdirSync(dirname(file), { recursive: true });
    let seq = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
    for (const { agent, text, at = Date.now(), ...rest } of posts)
      appendFileSync(file, `${JSON.stringify({ seq: ++seq, agent, text, time: boardTime(at), ...rest })}\n`);
    return seq;
  }

  /** As if everything of a Swarm had been written this many minutes ago. */
  age(coordinatorId, minutes) {
    const then = new Date(Date.now() - minutes * 60_000);
    for (const folder of [this.swarmFolder(coordinatorId), join(this.appDataDir, "conversations")].filter(existsSync))
      for (const name of readdirSync(folder)) utimesSync(join(folder, name), then, then);
  }

  /** Takes the steps after one away, as AGY does when it rewinds a conversation. */
  truncate(conversationId, afterStep) {
    const db = open(this.file(conversationId));
    db.prepare("DELETE FROM steps WHERE idx > ?").run(afterStep);
    db.close();
  }
}
