/** Straight-alpha, downsampled RGBA. One pixel column is one terminal column;
 * two pixel rows form one terminal row. An odd final pixel row is not padded. */
export interface Thumbnail {
  columns: number;
  rows: number;
  widthPx: number;
  heightPx: number;
  pixels: Uint8Array;
}

type RGB = [number, number, number];
type Colors = {
  foreground: (r: number, g: number, b: number) => string;
  background: (r: number, g: number, b: number) => string;
};

const RESET_FG = "\x1b[39m";
const RESET_BG = "\x1b[49m";

export function validThumbnail(thumbnail: unknown): thumbnail is Thumbnail {
  if (!thumbnail || typeof thumbnail !== "object") return false;
  const { widthPx: width, heightPx: height, columns, rows, pixels } = thumbnail as Partial<Thumbnail>;
  return (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    width <= 64 &&
    height >= 1 &&
    height <= 40 &&
    columns === width &&
    rows === Math.ceil(height / 2) &&
    pixels instanceof Uint8Array &&
    pixels.length === width * height * 4
  );
}

const rgb = (value: number): RGB => [value >>> 16, (value >>> 8) & 255, value & 255];

function pixelValue(thumbnail: Thumbnail, canvas: RGB | undefined, x: number, y: number): number | null {
  if (y >= thumbnail.heightPx) return null;
  const pixels = thumbnail.pixels,
    offset = (y * thumbnail.widthPx + x) * 4;
  const alpha = pixels[offset + 3]!;
  if (alpha === 0) return null;
  const channel = (index: 0 | 1 | 2) =>
    canvas && alpha < 255
      ? Math.round((pixels[offset + index]! * alpha + canvas[index] * (255 - alpha)) / 255)
      : pixels[offset + index]!;
  return (channel(0) << 16) | (channel(1) << 8) | channel(2);
}

class HalfBlockRow {
  readonly #colors: Colors;
  #line = "";
  #foreground: number | undefined;
  #background: number | null | undefined;

  constructor(colors: Colors) {
    this.#colors = colors;
  }

  #setForeground(value: number): void {
    if (this.#foreground === value) return;
    this.#line += this.#colors.foreground(...rgb(value));
    this.#foreground = value;
  }

  #setBackground(value: number | null): void {
    if (this.#background === value) return;
    this.#line += value === null ? RESET_BG : this.#colors.background(...rgb(value));
    this.#background = value;
  }

  cell(top: number | null, bottom: number | null): void {
    if (top !== null) {
      this.#setForeground(top);
      this.#setBackground(bottom);
      this.#line += "▀";
    } else if (bottom === null) {
      this.#setBackground(null);
      this.#line += " ";
    } else {
      this.#setForeground(bottom);
      this.#setBackground(null);
      this.#line += "▄";
    }
  }

  finish(): string {
    return this.#line + RESET_FG + RESET_BG;
  }
}

// Partial alpha can be blended only on a known canvas; leave fully transparent cells unpainted.
export function renderThumbnail(thumbnail: Thumbnail, colors: Colors, canvas?: RGB): string[] {
  if (!validThumbnail(thumbnail)) return [];
  const lines: string[] = [];
  for (let y = 0; y < thumbnail.heightPx; y += 2) {
    const row = new HalfBlockRow(colors);
    for (let x = 0; x < thumbnail.widthPx; x++)
      row.cell(pixelValue(thumbnail, canvas, x, y), pixelValue(thumbnail, canvas, x, y + 1));
    lines.push(row.finish());
  }
  return lines;
}

export function terminalThumbnail(
  tui: typeof import("@earendil-works/pi-tui"),
  thumbnail: Thumbnail,
  canvas?: RGB,
): string[] {
  const mode = tui.getTerminalColorMode();
  return renderThumbnail(
    thumbnail,
    {
      foreground: (r, g, b) => tui.foregroundAnsi(tui.rgbColor(r, g, b), mode),
      background: (r, g, b) => tui.backgroundAnsi(tui.rgbColor(r, g, b), mode),
    },
    canvas,
  );
}
