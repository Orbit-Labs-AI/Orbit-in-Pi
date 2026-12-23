export interface TerminalProgram {
  readonly session: string;
  readonly cwd: string;
  readonly command: readonly string[];
  readonly log: string;
}

export interface TaskTerminal {
  readonly attachCommand: string;
  /** Fails when the server did not say either way. */
  exists(): Promise<boolean>;
  send(text: string | undefined, keys: readonly string[]): Promise<void>;
  screen(lines: number): Promise<string>;
  /** The pid of its program, which leads the process group of everything that program starts. */
  leader(): Promise<number | undefined>;
  close(): Promise<void>;
}

/** The terminals of one Pi process. */
export interface TerminalServer {
  assertAvailable(): void;
  start(program: TerminalProgram): Promise<number | undefined>;
  terminal(session: string): TaskTerminal;
}
