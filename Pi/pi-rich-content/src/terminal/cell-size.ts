import type { TUI } from "@earendil-works/pi-tui";

type Tui = Pick<typeof import("@earendil-works/pi-tui"), "getCapabilities" | "getCellDimensions">;
interface Output {
  on(event: "resize", listener: () => void): unknown;
  off(event: "resize", listener: () => void): unknown;
}

const SETTLED_MS = 120;
const ANSWER = /^\x1b\[6;(\d+);(\d+)t$/;

// Pi asks once, but an inactive tab may guess wrong, and font or display changes invalidate the answer.
export class CellSize {
  readonly #tui: Tui;
  readonly #output: Output;
  readonly #resized: () => void;
  #screen: TUI | undefined;
  #unlisten: () => void = () => {};
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(tui: Tui, output: Output = process.stdout) {
    this.#tui = tui;
    this.#output = output;
    this.#resized = () => {
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => {
        this.ask();
      }, SETTLED_MS);
      this.#timer.unref();
    };
    output.on("resize", this.#resized);
  }

  follow(screen: TUI): void {
    if (screen === this.#screen) return;
    this.#unlisten();
    this.#screen = screen;
    // Pi takes an answer whenever it comes, and draws everything anew for each: one without news stays here.
    this.#unlisten =
      screen.addInputListener?.((data) => (this.#known(data) ? { consume: true } : undefined)) ?? (() => {});
  }

  ask(): void {
    if (!this.#tui.getCapabilities().images) return;
    try {
      this.#screen?.terminal.write("\x1b[16t");
    } catch {
      /* A closing terminal has no size. */
    }
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#output.off("resize", this.#resized);
    this.#unlisten();
    this.#screen = undefined;
  }

  #known(data: string): boolean {
    const answer = ANSWER.exec(data),
      { widthPx, heightPx } = this.#tui.getCellDimensions();
    return answer !== null && Number(answer[1]) === heightPx && Number(answer[2]) === widthPx;
  }
}
