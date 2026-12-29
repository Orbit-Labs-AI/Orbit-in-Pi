export interface TerminalProgram {
  readonly session: string;
  readonly cwd: string;
  readonly command: readonly string[];
  readonly log: string;
  /** All of its variables, also where the server was started with others. */
  readonly env: NodeJS.ProcessEnv;
}

/** A single supervisor sweep can share a list of pane leaders. Signals always require a fresh lookup. */
export type Inspection = Map<string, Promise<ReadonlyMap<string, number | undefined>>>;

export interface TaskTerminal {
  readonly attachCommand: string;
  /** Fails when the server did not say either way. */
  exists(): Promise<boolean>;
  send(text: string | undefined, keys: readonly string[]): Promise<void>;
  screen(lines: number): Promise<string>;
  /** The pid of its program, which leads the process group of everything that program starts. */
  leader(inspection?: Inspection): Promise<number | undefined>;
  close(): Promise<void>;
  /** From now on its output goes to this log. */
  save(log: string): Promise<void>;
}

/** The terminals of one Pi process. */
export interface TerminalServer {
  assertAvailable(): void;
  start(program: TerminalProgram): Promise<number | undefined>;
  terminal(session: string): TaskTerminal;
}
