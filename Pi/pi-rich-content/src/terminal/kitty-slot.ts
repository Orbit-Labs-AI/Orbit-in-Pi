import { randomInt } from "node:crypto";
import { KittyFile, type KittyFeedback } from "./kitty-file.ts";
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

const PART_BYTES = 48 * 1024;
const synchronized = (text: string): string => `\x1b[?2026h${text}\x1b[?2026l`;

export class KittySlot {
  /** Konsole reads IDs as signed 32-bit numbers. */
  readonly id = randomInt(1, 0x7fff_ffff);
  readonly #write: (text: string) => void;
  readonly #detach: () => void;
  readonly #lost: () => void;
  readonly #file: KittyFile | undefined;
  #command: { controls: string; data: string | Buffer } | undefined;
  #writing: { next: NodeJS.Immediate; start: number } | undefined;
  #hidden = false;
  #missing = false;
  #virtual: string | undefined;
  // A different placement number makes Pi draw again after the terminal freed the picture.
  #generation = 0;
  #disposed = false;

  constructor(terminal: TerminalWriter, lost: () => void = () => {}, feedback?: KittyFeedback) {
    this.#lost = lost;
    // The class's own method: frames skip the observers other pictures put on this terminal, which read every byte.
    const own = (Object.getPrototypeOf(terminal) as Partial<TerminalWriter> | null)?.write;
    const binding = observeFrames(terminal, { cleared: () => this.#resend() });
    this.#write = own?.bind(terminal) ?? binding.write;
    this.#detach = binding.dispose;
    if (
      feedback?.addInputListener &&
      !process.env.SSH_CONNECTION &&
      !process.env.SSH_CLIENT &&
      !process.env.SSH_TTY &&
      !process.env.TMUX
    )
      this.#file = new KittyFile(
        feedback,
        this.id,
        (text) => this.#output(synchronized(text)),
        () => this.#resend(),
      );
  }

  frame(data: string, columns: number, rows: number): number {
    return this.#send(`a=T,f=100,U=1,C=1,i=${this.id},c=${columns},r=${rows}`, data);
  }

  cells(columns: number, rows: number): string[] {
    return placeholderRows(this.id, columns, rows);
  }

  get writing(): boolean {
    return !!this.#writing;
  }

  keep(data: string | Buffer): void {
    this.#send(`a=t,f=100,i=${this.id}`, data);
  }

  hide(): void {
    if (this.#hidden || this.#disposed) return;
    this.#hidden = true;
    this.#virtual = undefined;
    this.#output(`\x1b_Ga=d,d=i,i=${this.id},q=2\x1b\\`);
  }

  reveal(): void {
    this.#hidden = false;
    if (this.#missing && this.#command) {
      this.#missing = false;
      this.#send(this.#command.controls, this.#command.data);
    }
  }

  place({ columns, rows, x, y, width, height }: Placement, virtual = false): string {
    const id = virtual ? "U=1" : "p=" + (1 + (this.#generation % 2));
    const place = `\x1b_Ga=p,q=2,C=1,i=${this.id},${id},c=${columns},r=${rows},x=${x},y=${y},w=${width},h=${height}\x1b\\`;
    if (!virtual) return place;
    if (place !== this.#virtual) {
      this.#output(place);
      this.#virtual = place;
    }
    return "";
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#interrupt();
    this.#file?.dispose();
    this.#detach();
    if (this.#command) this.#output(`\x1b_Ga=d,d=I,i=${this.id},q=2\x1b\\`);
    this.#command = undefined;
  }

  #send(controls: string, data: string | Buffer): number {
    if (this.#disposed) return 0;
    this.#interrupt();
    this.#command = { controls, data };
    const start = performance.now();
    if (!this.#file?.send(controls, data)) {
      const inline = controls + ",q=2";
      if (typeof data === "string" || data.length <= PART_BYTES) {
        const png = typeof data === "string" ? data : data.toString("base64");
        this.#output(synchronized(graphicsCommand(inline, png)));
      } else {
        // Neither a late file probe nor Pi clearing the previous placement may split a Kitty upload.
        this.#file?.dispose();
        this.#part(inline, data, 0);
      }
    }
    return performance.now() - start;
  }

  // A TTY write on macOS is synchronous. Yield between complete groups of Kitty chunks on an inline connection.
  #part(controls: string, bytes: Buffer, start: number): void {
    const next = setImmediate(() => {
      const end = start + PART_BYTES;
      const more = end < bytes.length;
      this.#output(graphicsCommand(controls, bytes.toString("base64", start, end), more));
      if (more) this.#part("", bytes, end);
      else {
        this.#writing = undefined;
        this.#lost();
      }
    });
    this.#writing = { next, start };
  }

  #interrupt(): void {
    if (!this.#writing) return;
    const { next, start } = this.#writing;
    clearImmediate(next);
    this.#writing = undefined;
    if (start) this.#output("\x1b_Gm=0,q=2;\x1b\\");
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
      this.#virtual = undefined;
      if (this.#hidden) {
        this.#missing = true;
        return;
      }
      this.#send(this.#command.controls, this.#command.data);
      this.#generation++;
      this.#lost();
    });
  }
}
