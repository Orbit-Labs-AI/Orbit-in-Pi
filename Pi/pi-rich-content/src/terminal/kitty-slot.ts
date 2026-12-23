import { randomInt } from "node:crypto";
import { observeFrames, type TerminalWriter } from "./kitty-frames.ts";
import { graphicsCommand, placeholderRows } from "./kitty-wire.ts";

interface Placement {
  columns: number;
  rows: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const synchronized = (text: string): string => `\x1b[?2026h${text}\x1b[?2026l`;

export class KittySlot {
  /** Konsole reads IDs as signed 32-bit numbers. */
  readonly id = randomInt(1, 0x7fff_ffff);
  readonly #write: (text: string) => void;
  readonly #detach: () => void;
  readonly #lost: () => void;
  #command: { controls: string; data: string } | undefined;
  // A different placement number makes Pi draw again after the terminal freed the picture.
  #generation = 0;
  #disposed = false;

  constructor(terminal: TerminalWriter, lost: () => void = () => {}) {
    this.#lost = lost;
    // The class's own method: frames skip the observers other pictures put on this terminal, which read every byte.
    const own = (Object.getPrototypeOf(terminal) as Partial<TerminalWriter> | null)?.write;
    const binding = observeFrames(terminal, { cleared: () => this.#resend() });
    this.#write = own?.bind(terminal) ?? binding.write;
    this.#detach = binding.dispose;
  }

  frame(data: string, columns: number, rows: number): number {
    return this.#send(`a=T,f=100,q=2,U=1,C=1,i=${this.id},c=${columns},r=${rows}`, data);
  }

  cells(columns: number, rows: number): string[] {
    return placeholderRows(this.id, columns, rows);
  }

  keep(data: string): void {
    this.#send(`a=t,f=100,q=2,i=${this.id}`, data);
  }

  place({ columns, rows, x, y, width, height }: Placement): string {
    return `\x1b_Ga=p,q=2,C=1,i=${this.id},p=${1 + (this.#generation % 2)},c=${columns},r=${rows},x=${x},y=${y},w=${width},h=${height}\x1b\\`;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#detach();
    if (this.#command) this.#output(`\x1b_Ga=d,d=I,i=${this.id},q=2\x1b\\`);
    this.#command = undefined;
  }

  #send(controls: string, data: string): number {
    if (this.#disposed) return 0;
    this.#command = { controls, data };
    const start = performance.now();
    this.#output(synchronized(graphicsCommand(controls, data)));
    return performance.now() - start;
  }

  #output(text: string): void {
    try {
      this.#write(text);
    } catch {
      /* A closing terminal must not break rendering or shutdown. */
    }
  }

  #resend(): void {
    if (this.#disposed || !this.#command) return;
    queueMicrotask(() => {
      if (this.#disposed || !this.#command) return;
      this.#send(this.#command.controls, this.#command.data);
      this.#generation++;
      this.#lost();
    });
  }
}
