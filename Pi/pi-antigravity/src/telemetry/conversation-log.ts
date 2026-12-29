import { AgentSteps, type AgentStep, type StepText } from "./agent-steps.ts";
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
  /** For the few conversations somebody looks at; undefined in the databases of early releases. */
  readonly #agent: AgentSteps | undefined;
  #isAgentRead = false;
  readonly #generations = new Generations();
  readonly #settledChildren: ChildConversation[] = [];
  #openChildren: ChildConversation[] = [];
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
    const hasPayload = columns.some(({ name }) => name === "step_payload");
    this.#agent = hasPayload ? new AgentSteps(db) : undefined;
    const payload = hasPayload ? `CASE WHEN step_type = ${STEP.toolCall} THEN step_payload END` : "NULL";
    this.#query = `SELECT idx, step_type, status, metadata, ${payload} AS payload FROM steps WHERE idx > ? ORDER BY idx ASC`;
  }

  get children(): readonly ChildConversation[] {
    return [...this.#settledChildren, ...this.#openChildren];
  }

  get inputs(): AgyInputs {
    return this.#inputs;
  }

  get steps(): readonly StepTelemetry[] {
    return [...this.#settled, ...this.#open];
  }

  get agentSteps(): readonly AgentStep[] {
    if (!this.#isAgentRead) this.#agent?.refresh();
    this.#isAgentRead = true;
    return this.#agent?.all ?? [];
  }

  textOf(stepIdx: number): StepText | undefined {
    return this.#agent?.textOf(stepIdx);
  }

  hasPrompt(text: string): boolean {
    const query = `SELECT 1 FROM steps WHERE step_type = ${STEP.userInput} AND instr(step_payload, ?) LIMIT 1`;
    return this.#db.prepare(query).all(Buffer.from(text)).length > 0;
  }

  /** Reads what is new; false when rows were taken away, and everything has to be read again. */
  refresh(): boolean {
    this.#isAgentRead = false;
    const newest = this.#db.prepare("SELECT max(idx) AS newest FROM steps").all()[0]?.newest;
    if ((typeof newest === "number" ? newest : -1) < this.#last) return false;
    this.#generations.load(this.#db);
    const rows = this.#db.prepare(this.#query).all(this.#last);
    const answered = lastAnsweredPrompt(rows);
    const open: StepTelemetry[] = [];
    const openInputs: Inputs = { prompts: 0, toolResults: 0 };
    const openChildren: ChildConversation[] = [];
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
      }
      (settling ? this.#settledChildren : openChildren).push(...childConversationsOf(row));
      if (input) (settling ? this.#settledInputs : openInputs)[input]++;
      if (step && settling) this.#settled.push(step);
      else if (step) open.push(isAbandoned || isFinished(row) ? step : { ...step, unfinished: true });
    }
    this.#open = open;
    this.#openChildren = openChildren;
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
