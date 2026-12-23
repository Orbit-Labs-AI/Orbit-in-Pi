import { getImageDimensions } from "@earendil-works/pi-tui";
import { KittySlot } from "../terminal/kitty-slot.ts";
import type { Area, Camera } from "./camera.ts";
import { cellPixels } from "./cells.ts";
import type { StageHost } from "./stage.ts";
import type { StillSource } from "./still-source.ts";

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/**
 * A picture the terminal crops and scales itself. It is sent once, in full; every step of zoom only says which part to
 * show, so zooming keeps the picture's own resolution and costs nothing.
 */
export class TerminalPicture implements StillSource {
  readonly #slot: KittySlot;
  readonly #describe: (size: string) => string;
  #size: { widthPx: number; heightPx: number } | undefined;
  #failed = false;

  /** `describe` says what the picture is, given its size once that is known. */
  constructor(
    host: StageHost,
    terminal: { write(text: string): void },
    png: Promise<string | undefined>,
    describe: (size: string) => string,
  ) {
    this.#describe = describe;
    this.#slot = new KittySlot(terminal, () => host.changed());
    void png
      .catch(() => undefined)
      .then((data) => {
        this.#size = (data && getImageDimensions(data, "image/png")) || undefined;
        if (data && this.#size) this.#slot.keep(data);
        else this.#failed = true;
        host.changed();
      });
  }

  grid(area: Area): Area & { cellWidth: number; cellHeight: number } {
    return { ...area, ...cellPixels() };
  }

  draw(camera: Camera, grid: Area): readonly string[] | string {
    if (this.#failed) return "This picture cannot be decoded.";
    if (!this.#size) return "Opening the picture…";
    camera.adopt({ naturalWidth: this.#size.widthPx, naturalHeight: this.#size.heightPx });
    const view = camera.view();
    if (!view) return "";
    const horizontal = this.#axis(view.x, view.naturalWidth, view.scale, view.widthPx, grid.columns);
    const vertical = this.#axis(view.y, view.naturalHeight, view.scale, view.heightPx, grid.rows);
    const rows = Array.from({ length: vertical.first + vertical.cells }, () => "");
    rows[vertical.first] =
      " ".repeat(horizontal.first) +
      this.#slot.place({
        columns: horizontal.cells,
        rows: vertical.cells,
        x: horizontal.from,
        y: vertical.from,
        width: horizontal.length,
        height: vertical.length,
      });
    return rows;
  }

  /** On one axis: the first cell and how many the picture covers, and the part of the picture they show. */
  #axis(
    offset: number,
    natural: number,
    scale: number,
    viewport: number,
    cells: number,
  ): { first: number; cells: number; from: number; length: number } {
    const cell = viewport / cells;
    const shown = Math.min(natural * scale, viewport);
    const first = clamp(Math.round(offset / cell), 0, cells - 1);
    const from = clamp(Math.floor(-offset / scale), 0, natural - 1);
    return {
      first,
      cells: clamp(Math.round(shown / cell), 1, cells - first),
      from,
      length: clamp(Math.round(shown / scale), 1, natural - from),
    };
  }

  describe(): string {
    return this.#describe(this.#size ? `${this.#size.widthPx}×${this.#size.heightPx}` : "");
  }

  dispose(): void {
    this.#slot.dispose();
  }
}
