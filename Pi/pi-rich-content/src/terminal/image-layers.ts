import type { TerminalWriter } from "./kitty-frames.ts";

export type ImageScope = "transcript" | "draft" | "input";
interface Layer {
  attach(terminal: TerminalWriter): void;
  detach(): void;
  renew(): void;
  dispose(): void;
}

// Draft and input pixels are disposable; editing must never evict a transcript image.
export class ImageLayers<T extends Layer> {
  readonly transcript: T;
  readonly draft: T;
  readonly input: T;
  readonly all: readonly T[];
  #terminal?: TerminalWriter;

  constructor(create: () => T) {
    this.transcript = create();
    this.draft = create();
    this.input = create();
    this.all = [this.transcript, this.draft, this.input];
  }

  attach(terminal: TerminalWriter) {
    if (this.#terminal === terminal) return;
    this.detach();
    for (const layer of this.all) layer.attach(terminal);
    this.#terminal = terminal;
  }

  detach() {
    if (!this.#terminal) return;
    for (const layer of this.all) layer.detach();
    this.#terminal = undefined;
  }

  /** The input field is drawn before the chat, and says itself which pictures it still shows. */
  renew() {
    this.transcript.renew();
    this.draft.renew();
  }

  dispose() {
    for (const layer of this.all) layer.dispose();
    this.#terminal = undefined;
  }
}
