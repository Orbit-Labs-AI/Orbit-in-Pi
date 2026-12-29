import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolder } from "../files/temporary.ts";

export interface KittyFeedback {
  addInputListener(listener: (data: string) => { consume: true } | undefined): () => void;
}

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
export const KITTY_REPLY_MS = 500;

/** Ask the terminal to read one private file. Never overwrite pixels before it confirms reading them.
 * While the writer is busy only the newest picture is kept. No reply, or an error, switches back to inline PNG. */
export class KittyFile {
  readonly #write: (text: string) => void;
  readonly #retry: () => void;
  readonly #unlisten: () => void;
  #folder: string | undefined;
  #waiting: ReturnType<typeof setTimeout> | undefined;
  #ready = false;
  #closed = false;
  #next: { controls: string; png: string | Buffer } | undefined;

  constructor(input: KittyFeedback, id: number, write: (text: string) => void, retry: () => void) {
    this.#write = write;
    this.#retry = retry;
    const reply = new RegExp(`^\\x1b_Gi=${id}(?:,p=\\d+)?;([^\\x1b]*)\\x1b\\\\$`);
    this.#unlisten = input.addInputListener((data) => {
      const match = reply.exec(data);
      if (!match) return;
      if (this.#waiting) this.#answered(match[1] === "OK");
      return { consume: true };
    });
    void ownedFolder("preview").then(
      (folder) => {
        this.#folder = folder;
        if (this.#closed) this.dispose();
        else this.#submit(`a=q,f=100,i=${id}`, PIXEL);
      },
      () => this.dispose(),
    );
  }

  send(controls: string, png: string | Buffer): boolean {
    if (!this.#ready || this.#closed) return false;
    if (this.#waiting) this.#next = { controls, png };
    else this.#submit(`${controls},q=0`, png);
    return true;
  }

  dispose(): void {
    this.#next = undefined;
    if (!this.#closed && this.#waiting) process.once("exit", this.#remove);
    this.#closed = true;
    if (this.#waiting) return;
    this.#unlisten();
    process.off("exit", this.#remove);
    this.#remove();
  }

  // The receipt timer is unreferenced. A clean process exit can precede the terminal's last reply.
  readonly #remove = (): void => {
    if (!this.#folder) return;
    try {
      rmSync(this.#folder, { recursive: true, force: true });
    } catch {
      // An interrupted removal leaves the owner marker for the next startup.
    }
    this.#folder = undefined;
  };

  #submit(controls: string, png: string | Buffer): void {
    if (!this.#folder) return;
    try {
      // The picture must precede its cells; time this write together with the terminal for backpressure.
      const path = join(this.#folder, "frame.png");
      writeFileSync(path, typeof png === "string" ? Buffer.from(png, "base64") : png, { mode: 0o600 });
      this.#waiting = setTimeout(() => this.#answered(false), KITTY_REPLY_MS).unref();
      this.#write(`\x1b_G${controls},t=f;${Buffer.from(path).toString("base64")}\x1b\\`);
    } catch {
      this.#answered(false);
    }
  }

  #answered(ok: boolean): void {
    clearTimeout(this.#waiting);
    this.#waiting = undefined;
    if (!ok || this.#closed) {
      const retry = !this.#closed && this.#ready;
      this.dispose();
      if (retry) this.#retry();
      return;
    }
    this.#ready = true;
    const next = this.#next;
    this.#next = undefined;
    if (next) this.send(next.controls, next.png);
  }
}
