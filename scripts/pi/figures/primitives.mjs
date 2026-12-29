/** The page with its title and logo, and what everything on it is made of: tags, lines of text, rules and arrows. */
import { PAGE } from "./grid.mjs";
import { logo } from "./logo.mjs";
import { esc, measureText, pick } from "./text.mjs";
import { FONTS } from "./theme.mjs";

const LOGO = 56;
/** The middle of the page's head: of the logo, and of title and subtitle together. */
const HEAD = 52;
/** Half the height of capitals, as part of the font size: it puts a line of text level with an icon or an arrow. */
const MIDDLE = 0.35;
/** Fonts of other systems are a little wider than the one the text is measured with. */
const OTHER_FONTS = 1.05;
const BEND = 10;
const TIP = { length: 5, half: 4 };

const num = (value) => String(Math.round(value * 100) / 100);

/** An SVG element; what is undefined or false is left out. */
export function tag(name, attributes, content) {
  const list = Object.entries(attributes)
    .filter(([, value]) => value !== undefined && value !== false)
    .map(([key, value]) => ` ${key}="${typeof value === "number" ? num(value) : value}"`)
    .join("");
  return content === undefined ? `<${name}${list}/>` : `<${name}${list}>${content}</${name}>`;
}

const refuse = (figure, problem, size, limit, text) => {
  throw new Error(
    `${figure}: text ${problem} (${Math.round(size)}px > ${Math.round(limit)}px): ${JSON.stringify(text)}`,
  );
};

export function assertFitsHeight(figure, height, limit, text) {
  if (height > limit) refuse(figure, "overflows its box", height, limit, text);
}

function assertFitsWidth(figure, width, limit, text) {
  if (width * OTHER_FONTS > limit) refuse(figure, "wider than its place", width * OTHER_FONTS, limit, text);
}

const look = ({ bold, color, mono }) => ({ class: mono && "mono", "font-weight": bold && 600, fill: color });

/**
 * One line of text. `cy` is the line its middle stands on, `y` a baseline, `room` the width it may take. `value` is a
 * string, a bilingual pair, or a list of these and of `{ value, color, bold, mono }` for parts that look different.
 */
export function text(pal, locale, { anchor, bold, color = pal.body, cy, mono, room, size = 14, value, x, y }) {
  const spans = (Array.isArray(value) ? value : [value]).map((span) => {
    const { value: words, ...own } = span?.value === undefined ? { value: span } : span;
    return { bold, color, mono, ...own, words: pick(words, locale) };
  });
  const width = spans.reduce((sum, span) => sum + measureText(span.words, size, span), 0);
  const line = spans.map(({ words }) => words).join("");
  const margin = PAGE.margin / 2;
  const free = { middle: 2 * Math.min(x, PAGE.width - x) - 2 * margin, end: x - margin }[anchor || "start"];
  assertFitsWidth(pal.figure, width, room ?? free ?? PAGE.width - x - margin, line);
  const place = { x, y: y ?? cy + size * MIDDLE, "text-anchor": anchor, "font-size": size };
  if (spans.length === 1) return tag("text", { ...place, ...look(spans[0]) }, esc(line));
  return tag(
    "text",
    { ...place, fill: color },
    spans.map((span) => tag("tspan", look(span), esc(span.words))).join(""),
  );
}

/** A hairline between two points. */
export const rule = (pal, _locale, { color = pal.line, dashed, from, to, width = 1 }) =>
  tag("path", {
    d: `M${from.map(num).join(" ")}L${to.map(num).join(" ")}`,
    stroke: color,
    "stroke-width": width,
    "stroke-dasharray": dashed && "3 4",
  });

const toward = ([x, y], [tx, ty], distance) => {
  const length = Math.hypot(tx - x, ty - y) || 1;
  return [x + ((tx - x) / length) * distance, y + ((ty - y) / length) * distance];
};
const point = (place) => place.map(num).join(" ");

/** The open tip of an arrow that comes from `before` and ends at `end`. */
function tip(before, end) {
  const [bx, by] = toward(end, before, TIP.length);
  const [dx, dy] = [((end[1] - by) / TIP.length) * TIP.half, ((bx - end[0]) / TIP.length) * TIP.half];
  return `M${point([bx + dx, by + dy])}L${point(end)}L${point([bx - dx, by - dy])}`;
}

/** A thin arrow, straight or with rounded bends at `via`; `both` gives it two tips. A label stands above its middle. */
export function arrow(pal, locale, { both, color = pal.arrow, dashed, from, label, to, via = [] }) {
  const points = [from, ...via, to];
  const stretches = via.map((corner, index) => {
    const [before, after] = [points[index], points[index + 2]];
    const reach = (end) => Math.min(BEND, Math.hypot(end[0] - corner[0], end[1] - corner[1]) / 2);
    return `L${point(toward(corner, before, reach(before)))}Q${point(corner)} ${point(toward(corner, after, reach(after)))}`;
  });
  const line = {
    fill: "none",
    stroke: color,
    "stroke-width": 1.5,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  };
  const tips = tip(points.at(-2), to) + (both ? tip(points[1], from) : "");
  return [
    tag("path", {
      d: `M${point(from)}${stretches.join("")}L${point(to)}`,
      ...line,
      "stroke-dasharray": dashed && "1 5",
    }),
    tag("path", { d: tips, ...line }),
    label &&
      text(pal, locale, {
        x: (from[0] + to[0]) / 2,
        y: Math.min(from[1], to[1]) - 10,
        value: label,
        size: 13,
        color: pal.muted,
        anchor: "middle",
      }),
  ];
}

/** The shadow of what lies above the page. */
export const lift = (pal) =>
  `<defs><filter id="lift" x="-20%" y="-30%" width="140%" height="180%"><feDropShadow dx="0" dy="6" stdDeviation="9" flood-color="${pal.shadow}" flood-opacity="${pal.shadowOpacity}"/></filter></defs>`;

export function svgDocument({ body = [], height, locale = "en", pal, subtitle, title, width }) {
  const room = width - 2 * PAGE.margin - LOGO - 16;
  const at = { x: PAGE.margin, room };
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="t" lang="${locale}" xml:lang="${locale}" font-family="${FONTS.sans}">`,
    `<title id="t">${esc(pick(title, locale))}</title>`,
    `<style>.mono{font-family:${FONTS.mono}}text{white-space:pre;font-variant-numeric:tabular-nums}</style>`,
    lift(pal),
    tag("rect", { x: 0.5, y: 0.5, width: width - 1, height: height - 1, rx: 20, fill: pal.canvas, stroke: pal.line }),
    text(pal, locale, { ...at, y: HEAD - 4, value: title, size: 20, bold: true, color: pal.ink }),
    subtitle && text(pal, locale, { ...at, y: HEAD + 18, value: subtitle, color: pal.muted }),
    logo(pal.theme, { x: width - PAGE.margin - LOGO, y: HEAD - LOGO / 2, size: LOGO }),
    ...body.flat(Infinity),
    "</svg>",
    "",
  ]
    .filter((line) => typeof line === "string")
    .join("\n");
}
