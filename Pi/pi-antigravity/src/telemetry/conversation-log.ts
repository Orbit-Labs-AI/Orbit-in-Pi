import { Generations } from "./generations.ts";
import { childConversationsOf, inputOf, isFinished, isRequest, lastAnsweredPrompt, STEP } from "./rows.ts";
import type { SqliteDatabase, SqliteRow } from "./sqlite.ts";
import { StepReader } from "./steps.ts";
import type { AgyInputs, ChildConversation, StepTelemetry } from "./types.ts";

type Inputs = { -readonly [K in keyof AgyInputs]: AgyInputs[K] };

/** Rows AGY will not change any more are read once; those after the first it may still change, every time. */
export class ConversationLog {
  readonly #db: SqliteDatabase;
  readonly #query: string;
  readonly #generations = new Generations();
  readonly #children: ChildConversation[] = [];
  readonly #settledInputs: Inputs = { prompts: 0, toolResults: 0 };
  readonly #settled: StepTelemetry[] = [];
  #open: StepTelemetry[] = [];
  #inputs: AgyInputs = { prompts: 0, toolResults: 0 };
  #reader = new StepReader(this.#generations);
  #last = -1;

  constructor(db: SqliteDatabase) {
    this.#db = db;
    const columns = db.prepare("PRAGMA table_info(steps)").all();
    // The databases of early releases have no payload, and with it no word of the agents AGY started.
    const payload = columns.some(({ name }) => name === "step_payload")
      ? `CASE WHEN step_type = ${STEP.toolCall} THEN step_payload END`
      : "NULL";
    this.#query = `SELECT idx, step_type, status, metadata, ${payload} AS payload FROM steps WHERE idx > ? ORDER BY idx ASC`;
  }

  get children(): readonly ChildConversation[] {
    return this.#children;
  }

  get inputs(): AgyInputs {
    return this.#inputs;
  }

  get steps(): readonly StepTelemetry[] {
    return [...this.#settled, ...this.#open];
  }

  /** Reads what is new; false when rows were taken away, and everything has to be read again. */
  refresh(): boolean {
    const newest = this.#db.prepare("SELECT max(idx) AS newest FROM steps").all()[0]?.newest;
    if ((typeof newest === "number" ? newest : -1) < this.#last) return false;
    this.#generations.load(this.#db);
    const rows = this.#db.prepare(this.#query).all(this.#last);
    const answered = lastAnsweredPrompt(rows);
    const open: StepTelemetry[] = [];
    const openInputs: Inputs = { prompts: 0, toolResults: 0 };
    let settling = true;
    let reader = this.#reader;
    for (const row of rows) {
      if (isRequest(row)) reader = reader.fork();
      const step = reader.read(row);
      const input = inputOf(row);
      const isAbandoned = isRequest(row) && Number(row.idx) < answered;
      settling &&= isAbandoned || this.#isSettled(row, step);
      if (settling) {
        this.#reader = reader;
        this.#last = Number(row.idx);
        this.#children.push(...childConversationsOf(row));
      }
      if (input) (settling ? this.#settledInputs : openInputs)[input]++;
      if (step && settling) this.#settled.push(step);
      else if (step) open.push(isAbandoned || isFinished(row) ? step : { ...step, unfinished: true });
    }
    this.#open = open;
    this.#inputs = {
      prompts: this.#settledInputs.prompts + openInputs.prompts,
      toolResults: this.#settledInputs.toolResults + openInputs.toolResults,
    };
    return true;
  }

  close(): void {
    try {
      this.#db.close();
    } catch {
      // It is closed already.
    }
  }

  /** A finished step can still miss its model, which AGY writes to another table a moment later. */
  #isSettled(row: SqliteRow, step: StepTelemetry | undefined): boolean {
    if (!isRequest(row) && row.step_type !== STEP.toolCall) return true;
    if (!isFinished(row)) return false;
    return !step || Boolean(step.isCompaction || step.modelSlug) || this.#generations.isEmpty;
  }
}
