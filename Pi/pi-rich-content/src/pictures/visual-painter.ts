import { KittyTransport, type SequenceSink } from "../terminal/kitty.ts";
import { terminalThumbnail, validThumbnail, type Thumbnail } from "./thumbnails.ts";

type Tui = typeof import("@earendil-works/pi-tui");
type TerminalWriter = { write(text: string): void };
export type VisualPaintMode = "kitty" | "ansi" | "off";

interface VisualPainterOptions {
  enabled(): boolean;
  /** Pi's terminal.showImages preference, not protocol detection. */
  images(): boolean;
  placeholders?(): boolean;
  sequence?: SequenceSink;
  screen?(): readonly string[] | undefined;
  gaveUp?(): void;
  forget?(id: number): void;
  /** A viewer replaces its single frame; inline painters retain every placement. */
  transient?: boolean;
}

/** A finished drawing. Its PNG is needed only until the terminal's transport holds it. */
interface Picture {
  data?: string;
  thumbnail: Thumbnail;
}

export interface VisualPainter {
  /** Asks the terminal, Pi's setting and the master switch. Who has the answer can pass it on to `paint`. */
  mode(): VisualPaintMode;
  paint(picture: Picture, key: string, columns: number, rows: number, mode?: VisualPaintMode): string[] | undefined;
  clear(): void;
  retain(rows: readonly string[]): void;
  renew(): void;
  attach(terminal: TerminalWriter): void;
  detach(): void;
  dispose(): void;
}

function fitThumbnail(thumb: Thumbnail, columns: number, rows: number): Thumbnail | undefined {
  if (!validThumbnail(thumb)) return undefined;
  const { widthPx: width, heightPx: height, pixels } = thumb;
  const scale = Math.min(1, columns / width, (rows * 2) / height);
  if (scale === 1) return thumb;
  const widthPx = Math.max(1, Math.floor(width * scale)),
    heightPx = Math.max(1, Math.floor(height * scale));
  const output = new Uint8Array(widthPx * heightPx * 4);
  for (let y = 0; y < heightPx; y++)
    for (let x = 0; x < widthPx; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / widthPx));
      const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / heightPx));
      output.set(pixels.subarray((sy * width + sx) * 4, (sy * width + sx) * 4 + 4), (y * widthPx + x) * 4);
    }
  return { columns: widthPx, rows: Math.ceil(heightPx / 2), widthPx, heightPx, pixels: output };
}

class Painter implements VisualPainter {
  readonly #tui: Tui;
  readonly #options: VisualPainterOptions;
  readonly #transport: KittyTransport;
  #disposed = false;
  #active: { key: string; columns: number; rows: number } | undefined;
  #hadPixels = false;

  constructor(tui: Tui, options: VisualPainterOptions) {
    this.#tui = tui;
    this.#options = options;
    this.#transport = new KittyTransport({
      enabled: () => this.#capability() === "kitty",
      write: options.sequence,
      screen: options.screen,
      gaveUp: options.gaveUp,
      forget: options.forget,
    });
  }

  #capability(): VisualPaintMode {
    const options = this.#options;
    if (this.#disposed || !options.enabled() || !options.images()) return "off";
    return options.placeholders?.() ? "kitty" : "ansi";
  }

  mode(): VisualPaintMode {
    const result = this.#capability();
    if (result !== "kitty" && this.#hadPixels) this.clear();
    return result;
  }

  paint(picture: Picture, key: string, columns: number, rows: number, mode = this.mode()): string[] | undefined {
    if (mode === "off" || !Number.isSafeInteger(columns) || !Number.isSafeInteger(rows) || columns < 1 || rows < 1)
      return undefined;
    if (mode === "kitty") {
      const id = this.#transport.id(`${key}\0${columns}x${rows}`);
      const placed = this.#kitty(picture, id, { key, columns, rows });
      if (placed) return placed;
      if (!picture.data && !this.#transport.isPast(id)) return undefined;
    }
    // A picture the terminal cannot take, or one that went for newer ones, still has its preview.
    return this.#ansi(picture, columns, rows);
  }

  #kitty(picture: Picture, id: number, place: { key: string; columns: number; rows: number }): string[] | undefined {
    const active = this.#active,
      transient = this.#options.transient,
      { key, columns, rows } = place;
    if (transient && active && (active.key !== key || active.columns !== columns || active.rows !== rows)) this.clear();
    if (!this.#transport.placed(id) && !(picture.data && this.#transport.transmit(id, picture.data, columns, rows)))
      return undefined;
    this.#hadPixels = true;
    if (transient) this.#active = place;
    return this.#transport.placeholders(id, columns, rows);
  }

  #ansi(picture: Picture, columns: number, rows: number): string[] | undefined {
    const tui = this.#tui;
    const thumbnail = fitThumbnail(picture.thumbnail, Math.min(64, columns), Math.min(20, rows));
    if (!thumbnail) return undefined;
    const lines = terminalThumbnail(tui, thumbnail);
    return lines.length ? lines : undefined;
  }

  clear(): void {
    this.#transport.reset();
    this.#active = undefined;
    this.#hadPixels = false;
  }

  retain(rows: readonly string[]): void {
    this.#transport.retain(rows);
  }

  renew(): void {
    this.#transport.renew();
  }

  attach(terminal: TerminalWriter): void {
    if (!this.#disposed) this.#transport.attach(terminal);
  }

  detach(): void {
    this.#transport.detach();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#active = undefined;
    this.#hadPixels = false;
    this.#transport.dispose();
  }
}

export function createVisualPainter(tui: Tui, options: VisualPainterOptions): VisualPainter {
  return new Painter(tui, options);
}
