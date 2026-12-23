import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { PageControls, Pointer } from "../browser/page-input.ts";
import type { StageHost } from "./stage.ts";

const DOUBLE_CLICK_MS = 450;

interface Cell {
  readonly width: number;
  readonly height: number;
}

/** The press the pointer is held down with: where it landed in the page, and whether it moved since. */
interface Press {
  readonly at: Promise<Pointer>;
  readonly count: number;
  dragged: boolean;
}

const quietly = (task: Promise<unknown>): void => void task.catch(() => undefined);

/** Turns the terminal's mouse into that of a page: clicks aim inside a cell, and what is selected by dragging is copied. */
export class PagePointer {
  readonly #host: Pick<StageHost, "copy">;
  #press: Press | undefined;
  #last = { time: 0, x: -1, y: -1, count: 0 };

  constructor(host: Pick<StageHost, "copy">) {
    this.#host = host;
  }

  press(page: PageControls, event: TuiMouseEvent, pointer: Pointer, cell: Cell): void {
    const count = this.#clicks(event);
    this.#press = { at: page.press(pointer, cell, count), count, dragged: false };
    quietly(this.#press.at);
  }

  drag(page: PageControls, pointer: Pointer): void {
    const press = this.#press;
    if (!press) return;
    press.dragged = true;
    quietly(press.at.then(() => page.move(pointer, 1)));
  }

  /** Lets go where the press hit, unless the pointer moved. */
  release(page: PageControls, pointer: Pointer): void {
    const press = this.#press;
    this.#press = undefined;
    if (!press) return;
    quietly(
      press.at
        .then((at) => page.release(press.dragged ? pointer : at, press.count, press.dragged))
        .then(async () => {
          if (!press.dragged && press.count < 2) return;
          const text = await page.selection();
          if (text.trim()) this.#host.copy(text);
        }),
    );
  }

  hover(page: PageControls, pointer: Pointer): void {
    quietly(page.move(pointer, 0));
  }

  wheel(page: PageControls, event: TuiMouseEvent, pointer: Pointer, cell: Cell): void {
    const distance = (event.wheelDelta ?? 0) * cell.height;
    quietly(page.wheel(pointer, event.shift ? distance : 0, event.shift ? 0 : distance));
  }

  #clicks({ x, y }: TuiMouseEvent): number {
    const time = performance.now();
    const last = this.#last;
    const again = time - last.time < DOUBLE_CLICK_MS && last.x === x && last.y === y;
    this.#last = { time, x, y, count: again ? (last.count % 3) + 1 : 1 };
    return this.#last.count;
  }
}
