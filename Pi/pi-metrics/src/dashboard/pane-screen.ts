/** The terminal of a pane, all of it: its content comes back when the program ends. */
export class PaneScreen {
  readonly #output: NodeJS.WriteStream;
  readonly #input: NodeJS.ReadStream;
  #shown: readonly string[] = [];

  constructor(output: NodeJS.WriteStream, input: NodeJS.ReadStream) {
    this.#output = output;
    this.#input = input;
  }

  get columns(): number {
    return this.#output.columns || 80;
  }

  get rows(): number {
    return this.#output.rows || 24;
  }

  /** The alternate screen without a cursor, with reports of the mouse. */
  enter(title: string, received: (data: string) => void, resized: () => void): void {
    this.#output.write(`\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b]0;${title}\x07`);
    if (this.#input.isTTY) this.#input.setRawMode(true);
    this.#input.setEncoding("utf8").on("data", received);
    this.#output.on("resize", () => {
      this.#shown = [];
      resized();
    });
  }

  leave(): void {
    if (this.#input.isTTY) this.#input.setRawMode(false);
    this.#output.write("\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l");
  }

  /** Writes the lines that changed, in one step where the terminal can. */
  paint(lines: readonly string[]): void {
    const all = this.#shown.length !== lines.length;
    // A line is cleared before it is written: after its last column the cursor still stands on that column, and
    // clearing to the end would take the last character away.
    const changed = lines.flatMap((line, row) =>
      all || this.#shown[row] !== line ? `\x1b[${row + 1};1H\x1b[0m\x1b[2K${line}` : [],
    );
    this.#shown = lines;
    if (changed.length) this.#output.write(`\x1b[?2026h${changed.join("")}\x1b[?2026l`);
  }
}
