/** The parts the drawings share: cards, windows, labels of attachments, notifications, bars and small signs. */
import { assertFitsHeight, rule, tag, text } from "./primitives.mjs";
import { measureText, pick, wrapText } from "./text.mjs";

const RADIUS = 12;
/** The height of a window's title bar. */
export const BAR = 36;
const CHIP = { height: 24, padding: 7, size: 13 };

const TONES = {
  card: (pal) => ({ fill: pal.card, stroke: pal.line }),
  well: (pal) => ({ fill: pal.well }),
  line: (pal) => ({ fill: pal.line }),
  soft: (pal) => ({ fill: pal.soft }),
  good: (pal) => ({ fill: pal.goodSoft }),
  bad: (pal) => ({ fill: pal.badSoft }),
  empty: (pal) => ({ fill: "none", stroke: pal.lineStrong, "stroke-dasharray": "3 4" }),
};

/** An area with round corners. Its outline runs inside the given size, so that neighbors line up to the pixel. */
export function card(pal, _locale, { color, height, lift, radius = RADIUS, tone = "card", width, x, y }) {
  const colors = color ? { fill: color } : TONES[tone](pal);
  const inset = colors.stroke ? 0.5 : 0;
  const box = { x: x + inset, y: y + inset, width: width - 2 * inset, height: height - 2 * inset, rx: radius - inset };
  return tag("rect", { ...box, ...colors, filter: lift && "url(#lift)" });
}

/** The window of a program, or with `panel` a part of one; what is in it starts `BAR` below its top. */
export function windowFrame(pal, locale, { height, panel, title, width, x, y }) {
  const corner = RADIUS - 1;
  const bar = `M${x + 1} ${y + BAR}v${corner - BAR + 1}q0-${corner} ${corner}-${corner}h${width - 2 * corner - 2}q${corner} 0 ${corner} ${corner}v${BAR - corner - 1}z`;
  return [
    card(pal, locale, { x, y, width, height, lift: true }),
    tag("path", { d: bar, fill: pal.well }),
    rule(pal, locale, { from: [x, y + BAR], to: [x + width, y + BAR] }),
    !panel &&
      [18, 34, 50].map((at) => dot(pal, locale, { cx: x + at, cy: y + BAR / 2, color: pal.lineStrong, r: 4.5 })),
    text(pal, locale, {
      x: panel ? x + 20 : x + width / 2,
      cy: y + BAR / 2,
      value: title,
      size: 13,
      color: pal.muted,
      anchor: !panel && "middle",
      room: width - (panel ? 40 : 140),
    }),
  ];
}

export const dot = (pal, _locale, { color = pal.solid, cx, cy, hollow, r = 4 }) =>
  tag("circle", {
    cx,
    cy,
    r,
    fill: hollow ? pal.canvas : color,
    stroke: hollow && color,
    "stroke-width": hollow && 1.5,
  });

/** A label such as `[PDF #1]` on a tint, in the letters of the terminal. */
export function chip(pal, locale, { cy, tone = "soft", value, x }) {
  const width = measureText(value, CHIP.size, { mono: true }) + 2 * CHIP.padding;
  return [
    card(pal, locale, { x, y: cy - CHIP.height / 2, width, height: CHIP.height, radius: 6, tone }),
    text(pal, locale, {
      x: x + CHIP.padding,
      cy,
      value,
      size: CHIP.size,
      mono: true,
      color: tone === "soft" ? pal.accent : pal.muted,
    }),
  ];
}

/** Text that breaks into lines, inside a box it may not leave. */
export function textBox(pal, locale, { height, leading = 20, size = 14, value, width, x, y, ...look }) {
  const content = pick(value, locale);
  const lines = wrapText(content, width, size, { ...look, figure: pal.figure });
  assertFitsHeight(pal.figure, (lines.length - 1) * leading + size, height, content);
  return lines.map((line, index) =>
    text(pal, locale, { ...look, x, y: y + size + index * leading, value: line, size }),
  );
}

const BELL =
  "M10 2.8a4.6 4.6 0 0 0-4.6 4.6c0 4.2-1.7 5.6-1.7 5.6h12.6s-1.7-1.4-1.7-5.6A4.6 4.6 0 0 0 10 2.8zM8.3 15.9a1.9 1.9 0 0 0 3.4 0";

/** A bell 20 px wide around its middle; crossed out where nothing rings. */
export const bell = (pal, _locale, { color = pal.muted, cx, cy, silent }) =>
  tag("path", {
    d: BELL + (silent ? "M3.4 2.6l13.2 14.8" : ""),
    transform: `translate(${cx - 10} ${cy - 10})`,
    fill: "none",
    stroke: color,
    "stroke-width": 1.6,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });

const BANNER_ICON = 36;
const BANNER = 60;

/** A notification of macOS. */
export function banner(pal, locale, { body, color = pal.accent, title, width, x, y }) {
  const words = x + 12 + BANNER_ICON + 12;
  const right = x + width - 16;
  return [
    card(pal, locale, { x, y, width, height: BANNER, radius: 16, lift: true }),
    tag("rect", { x: x + 12, y: y + 12, width: BANNER_ICON, height: BANNER_ICON, rx: 9, fill: color }),
    bell(pal, locale, { cx: x + 12 + BANNER_ICON / 2, cy: y + BANNER / 2, color: pal.card }),
    text(pal, locale, { x: words, cy: y + 21, value: title, bold: true, color: pal.ink, room: right - words - 40 }),
    text(pal, locale, {
      x: right,
      cy: y + 21,
      value: { en: "now", zh: "现在" },
      size: 13,
      color: pal.muted,
      anchor: "end",
    }),
    text(pal, locale, { x: words, cy: y + 40, value: body, room: right - words }),
  ];
}

/** A bar of which `share` is filled. */
export const meter = (pal, _locale, { color = pal.solid, cy, height = 6, share, width, x }) => [
  tag("rect", { x, y: cy - height / 2, width, height, rx: height / 2, fill: pal.line }),
  tag("rect", { x, y: cy - height / 2, width: width * share, height, rx: height / 2, fill: color }),
];

/** The arrow of a mouse, its tip at `x` and `y`. */
export const pointer = (pal, _locale, { x, y }) =>
  tag("path", {
    d: "M0 0V15.5L3.7 12.1L6.2 17.8L8.7 16.7L6.2 11.1H11.2Z",
    transform: `translate(${x} ${y})`,
    fill: pal.ink,
    stroke: pal.card,
    "stroke-width": 1.5,
    "stroke-linejoin": "round",
  });

/** A key of the keyboard. */
export const key = (pal, locale, { cy, value, x }) => [
  card(pal, locale, { x, y: cy - 12, width: 24, height: 24, radius: 6 }),
  text(pal, locale, { x: x + 12, cy, value, size: 13, color: pal.ink, anchor: "middle" }),
];
