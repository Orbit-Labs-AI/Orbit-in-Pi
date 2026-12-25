import { Resvg } from "@resvg/resvg-js";
import { UNITS } from "./formula-fonts.mjs";

/**
 * Every outline is this much heavier, in ems. The letters are cut for paper: on a screen their hairlines are about a pixel
 * wide and look paler than the text of the terminal, which has the same color.
 */
const WEIGHT = 0.016;

const round = (value) => Math.round(value * 1e4) / 1e4;
const units = (value) => Math.round(value * UNITS * 100) / 100;
const inked = (color, scale = 1) => `fill="${color}" stroke="${color}" stroke-width="${units(WEIGHT / scale)}"`;

/** A browser ignores the name of a color it does not know. resvg draws black then, which a dark terminal hides. */
function isColor(name) {
  if (/^(?:#[\da-f]{3,8}|black)$/iu.test(name)) return true;
  if (!/^[a-z]+$/iu.test(name)) return false;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><path fill="${name}" d="M0 0h1v1h-1z"/></svg>`;
  const [red, green, blue] = new Resvg(svg, { font: { loadSystemFonts: false } }).render().pixels;
  return red + green + blue > 0;
}

/** Collects what is drawn and how far the ink reaches. */
export class Canvas {
  #parts = [];
  #colors = new Map([[undefined, false]]);
  ink = [Infinity, Infinity, -Infinity, -Infinity];

  #knows(color) {
    if (!this.#colors.has(color)) this.#colors.set(color, isColor(color));
    return this.#colors.get(color);
  }

  #add(color, element, [left, top, right, bottom]) {
    if (color === "transparent" || right <= left || bottom <= top) return;
    this.#parts.push(element(this.#knows(color) ? color : "currentColor"));
    this.ink = [
      Math.min(this.ink[0], left),
      Math.min(this.ink[1], top),
      Math.max(this.ink[2], right),
      Math.max(this.ink[3], bottom),
    ];
  }

  glyph({ d, ink }, x, y, { em, color }) {
    const [left, top, right, bottom] = ink.map((value) => (value * em) / UNITS);
    this.#add(
      color,
      (ink) => `<path ${inked(ink, em)} transform="translate(${units(x)} ${units(y)}) scale(${round(em)})" d="${d}"/>`,
      [x + left, y + top, x + right, y + bottom],
    );
  }

  #block(x, y, width, height, color, paint) {
    const d = `M${units(x)} ${units(y)}h${units(width)}v${units(height)}h${units(-width)}z`;
    this.#add(color, (known) => `<path ${paint(known)} d="${d}"/>`, [x, y, x + width, y + height]);
  }

  rect(x, y, width, height, color) {
    this.#block(x, y, width, height, color, inked);
  }

  /** Behind text, so nothing stands there in a color nobody knows: that of the text would hide it. */
  background(x, y, width, height, color) {
    if (this.#knows(color)) this.#block(x, y, width, height, color, (fill) => `fill="${fill}"`);
  }

  line(x1, y1, x2, y2, { width, color, dash }) {
    const dashes = dash ? ` stroke-dasharray="${units(dash)}"` : "";
    const element = (stroke) =>
      `<path fill="none" stroke="${stroke}" stroke-width="${units(width + WEIGHT)}"${dashes} d="M${units(x1)} ${units(y1)}L${units(x2)} ${units(y2)}"/>`;
    const reach = width / 2;
    this.#add(color, element, [
      Math.min(x1, x2) - reach,
      Math.min(y1, y2) - reach,
      Math.max(x1, x2) + reach,
      Math.max(y1, y2) + reach,
    ]);
  }

  /** `reach` is how far below its top a drawing begins: KaTeX pads the one of a root. */
  picture(x, y, width, height, { viewBox, fit, d, color, reach }) {
    const scale = (height * UNITS) / Number(viewBox.split(" ")[3]);
    const element = (ink) =>
      `<svg x="${units(x)}" y="${units(y)}" width="${units(width)}" height="${units(height)}" viewBox="${viewBox}" preserveAspectRatio="${fit}"><path ${inked(ink, scale)} d="${d}"/></svg>`;
    this.#add(color, element, [x, y + reach, x + width, y + height]);
  }

  mirrored(axis, draw) {
    const outside = this.#parts;
    const ink = this.ink;
    this.#parts = [];
    this.ink = [Infinity, Infinity, -Infinity, -Infinity];
    draw();
    const [left, top, right, bottom] = this.ink;
    const inside = this.#parts.join("");
    this.#parts = outside;
    this.ink = ink;
    const element = () => `<g transform="translate(${units(2 * axis)} 0) scale(-1 1)">${inside}</g>`;
    this.#add(undefined, element, [2 * axis - right, top, 2 * axis - left, bottom]);
  }

  toString() {
    return this.#parts.join("");
  }
}
