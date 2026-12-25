import { Canvas } from "./formula-canvas.mjs";
import { glyphOf, loadGlyphs, piecesOf, UNITS } from "./formula-fonts.mjs";

// KaTeX builds a tree of boxes and leaves their widths to a browser. Its stylesheet gives the classes a fixed, small
// meaning; what follows is that meaning, in ems of the formula, with y growing downwards from the baseline.

/** Sizes from \tiny to \Huge; the class size6 is the normal one. */
const SIZES = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.44, 1.728, 2.074, 2.488];
const BOLD = "Bold";
const ITALIC = "Italic";
const FONTS = {
  textbf: { weight: BOLD },
  textit: { slant: ITALIC },
  textrm: { family: "Main" },
  textsf: { family: "SansSerif" },
  texttt: { family: "Typewriter" },
  mathnormal: { family: "Math", slant: ITALIC },
  mathit: { family: "Main", slant: ITALIC },
  mathrm: { slant: "" },
  mathbf: { family: "Main", weight: BOLD },
  boldsymbol: { family: "Math", weight: BOLD, slant: ITALIC },
  amsrm: { family: "AMS" },
  mathbb: { family: "AMS" },
  textbb: { family: "AMS" },
  mathcal: { family: "Caligraphic" },
  mathfrak: { family: "Fraktur" },
  textfrak: { family: "Fraktur" },
  mathboldfrak: { family: "Fraktur", weight: BOLD },
  textboldfrak: { family: "Fraktur", weight: BOLD },
  mathtt: { family: "Typewriter" },
  mathscr: { family: "Script" },
  textscr: { family: "Script" },
  mathsf: { family: "SansSerif" },
  mathboldsf: { family: "SansSerif", weight: BOLD },
  textboldsf: { family: "SansSerif", weight: BOLD },
  mathsfit: { family: "SansSerif", slant: ITALIC },
  mathitsf: { family: "SansSerif", slant: ITALIC },
  textitsf: { family: "SansSerif", slant: ITALIC },
  mainrm: { family: "Main", slant: "" },
  "small-op": { family: "Size1" },
  "large-op": { family: "Size2" },
  "delim-size1": { family: "Size1" },
  "delim-size4": { family: "Size4" },
};
const ALIGN = {
  msupsub: 0,
  "svg-align": 0,
  mfrac: 0.5,
  "op-limits": 0.5,
  "katex-accent": 0.5,
  "x-arrow": 0.5,
  mover: 0.5,
  munder: 0.5,
  "col-align-l": 0,
  "col-align-c": 0.5,
  "col-align-r": 1,
  "cd-label-left": 0,
  "cd-label-right": 1,
};
/** Space around a class: outside left and right, then inside left and right. */
const SPACE = {
  "katex-root": [5 / 18, -10 / 18, 0, 0],
  "x-arrow-pad": [0, 0, 0.5, 0.5],
  "cd-arrow-pad": [0, 0, 0.27778, 0.55556],
  boxpad: [0, 0, 0.3, 0.3],
  "cancel-pad": [0, 0, 0.2, 0.2],
  "cancel-lap": [-0.2, -0.2, 0, 0],
  anglpad: [0, 0, 0.03889, 0.03889],
};
/** Classes of our own, for lines that stand elsewhere than the others of their stack. */
const FLUSH = { "flush-left": 0, "flush-right": 1 };
/** Where the parts of an arrow or a brace stand: the left edge and the width, as shares of the whole. */
const PARTS = {
  "halfarrow-left": [0, 0.502],
  "halfarrow-right": [0.498, 0.502],
  "brace-left": [0, 0.251],
  "brace-center": [0.25, 0.5],
  "brace-right": [0.749, 0.251],
};

const ems = (value) => (value ? Number.parseFloat(value) : 0);
const total = (boxes) => boxes.reduce((sum, { width }) => sum + width, 0);
const space = (width) => ({ width, draw() {} });

/** What a node hands on: the size of its em, its font, its color and how its lines are aligned. */
function inherit({ classes, style }, parent) {
  const own = { ...parent };
  for (const [index, name] of classes.entries()) {
    Object.assign(own, FONTS[name]);
    if (name in ALIGN) own.align = ALIGN[name];
    if (name === "cancel-to") own.arrow = true;
    if (name.startsWith("reset-size")) own.em *= SIZES[classes[index + 1].slice(4) - 1] / SIZES[name.slice(10) - 1];
    if (name === "delimsizing" && /^size\d$/u.test(classes[index + 1]))
      own.family = `Size${classes[index + 1].slice(4)}`;
  }
  if (style.color) own.color = style.color;
  return own;
}

/** KaTeX leaves the numbers of equations to a counter of the browser. */
function numbered(node, count) {
  if (node.classes?.includes("eqn-num")) node.children = Array.from(`(${count.next++})`, plainText);
  for (const child of node.children ?? []) numbered(child, count);
  return node;
}

const plainText = (text) => ({ text, classes: [], style: {}, italic: 0 });

function piecesIn(node, parent) {
  const style = inherit(node, parent);
  if (node.text !== undefined) return piecesOf(node.text, style);
  return (node.children ?? []).flatMap((child) => (child.classes ? piecesIn(child, style) : []));
}

const row = (boxes) => ({
  width: total(boxes),
  flush: boxes.length === 1 ? boxes[0].flush : undefined,
  full: boxes.some((box) => box.full),
  draw(canvas, x, y, room) {
    let at = x;
    for (const box of boxes) {
      box.draw(canvas, at, y, room);
      at += box.width;
    }
  },
});

function symbol(node, style) {
  const glyphs = piecesOf(node.text, style).map(glyphOf);
  const { em } = style;
  return {
    width: (total(glyphs) / UNITS + node.italic) * em,
    draw(canvas, x, y) {
      let at = x;
      for (const glyph of glyphs) {
        canvas.glyph(glyph, at, y, style);
        at += (glyph.width / UNITS) * em;
      }
    },
  };
}

/** KaTeX stacks boxes as rows of height zero; a strut in each says how far its baseline is below the row. */
function stack(node, style) {
  const items = node.children[0].children[0].children.map((wrap) => {
    const own = inherit(wrap, style);
    const [strut, ...elements] = wrap.children;
    return {
      content: row(elements.map((element) => boxOf(element, own))),
      down: (ems(wrap.style.top) + ems(strut.style.height)) * own.em,
      left: ems(wrap.style.marginLeft) * own.em,
      right: ems(wrap.style.marginRight) * own.em,
      align: own.align,
    };
  });
  const width = Math.max(0, ...items.map(({ left, content, right }) => left + content.width + right));
  return {
    width,
    draw(canvas, x, y) {
      for (const { content, down, left, right, align } of items) {
        const room = width - left - right;
        const aside = content.full ? 0 : Math.max(0, room - content.width) * (content.flush ?? align);
        content.draw(canvas, x + left + aside, y + down, room);
      }
    },
  };
}

/** A rule over the whole width of its stack, standing on the baseline. */
function rule(node, { em, color }) {
  const height = ems(node.style.borderBottomWidth) * em;
  const dash = node.classes.includes("katex-hdashline") ? 3 * height : 0;
  return {
    width: 0,
    full: true,
    draw(canvas, x, y, room) {
      if (dash) canvas.line(x, y - height / 2, x + room, y - height / 2, { width: height, color, dash });
      else canvas.rect(x, y - height, room, height, color);
    },
  };
}

function drawing(svg, style) {
  const { viewBox, preserveAspectRatio: fit = "xMidYMid" } = svg.attributes;
  const { em, color } = style;
  return (canvas, x, y, width, height, reach = 0) => {
    for (const shape of svg.children) {
      if (shape.attributes) {
        const at = (value, whole) => (value.endsWith("%") ? (whole * Number.parseFloat(value)) / 100 : Number(value));
        const { x1, y1, x2, y2 } = shape.attributes;
        const line = { width: ems(shape.attributes["stroke-width"]) * em, color };
        const [startX, startY] = [x + at(x1, width), y + at(y1, height)];
        const [endX, endY] = [x + at(x2, width), y + at(y2, height)];
        canvas.line(startX, startY, endX, endY, line);
        const back = Math.atan2(startY - endY, startX - endX);
        for (const side of style.arrow ? [-0.45, 0.45] : [])
          canvas.line(
            endX,
            endY,
            endX + 0.25 * em * Math.cos(back + side),
            endY + 0.25 * em * Math.sin(back + side),
            line,
          );
      } else {
        canvas.picture(x, y, width, height, {
          viewBox,
          fit,
          d: /d="([^"]*)"/u.exec(shape.toMarkup())[1],
          color,
          reach,
        });
      }
    }
  };
}

/** A span around an SVG: as wide as it says, or as its stack. */
function picture(node, style) {
  const paint = drawing(node.children[0], style);
  const height = ems(node.style.height) * style.em;
  const fixed = ems(node.style.width) * style.em;
  const least = ems(node.style.minWidth) * style.em;
  const padding = node.height ? height - node.height * style.em : 0;
  return {
    width: fixed || least,
    full: !fixed,
    draw: (canvas, x, y, room) => paint(canvas, x, y - height, fixed || Math.max(room, least), height, padding),
  };
}

/** Arrows and braces of two or three drawings, and the frames of boxes. */
function stretchy(node, style) {
  const { em } = style;
  const height = ems(node.style.height) * em;
  const color = node.style.borderColor ?? style.color;
  const border = ems(node.style.borderWidth) * em;
  const has = (name) => node.classes.includes(name);
  const parts = node.children.map((child) => {
    const [left, share] = PARTS[child.classes.find((name) => name in PARTS)];
    return { left, share, paint: drawing(child.children[0], inherit(child, style)) };
  });
  return {
    width: ems(node.style.minWidth) * em,
    full: true,
    draw(canvas, x, y, room) {
      const top = y - height;
      for (const { left, share, paint } of parts) paint(canvas, x + left * room, top, share * room, height);
      canvas.background(x, top, room, height, node.style.backgroundColor);
      if (has("katex-sout")) canvas.rect(x, y - 0.08 * em, room, 0.08 * em, color);
      if (has("angl")) {
        const line = ems(node.style.borderTopWidth ?? "0.049em") * em;
        canvas.rect(x, top, room, line, color);
        canvas.rect(x + room - line, top, line, height, color);
      }
      if (border) {
        canvas.rect(x, top, room, border, color);
        canvas.rect(x, y - border, room, border, color);
        canvas.rect(x, top, border, height, color);
        canvas.rect(x + room - border, top, border, height, color);
      }
    },
  };
}

/** \rule draws with the borders of an empty box. */
function filled(node, { em, color }) {
  const width = ems(node.style.borderRightWidth) * em;
  const height = ems(node.style.borderTopWidth) * em;
  return { width, draw: (canvas, x, y) => canvas.rect(x, y - height, width, height, color) };
}

function separator(node, { em, color }) {
  const width = ems(node.style.borderRightWidth) * em;
  const height = ems(node.style.height) * em;
  const down = -ems(node.style.verticalAlign) * em;
  const dash = node.style.borderRightStyle === "dashed" ? 3 * width : 0;
  return {
    width: 0,
    draw(canvas, x, y) {
      if (dash) canvas.line(x, y + down - height, x, y + down, { width, color, dash });
      else canvas.rect(x - width / 2, y + down - height, width, height, color);
    },
  };
}

/** A box without width whose content reaches to the left, to the right or to both sides. */
const lap = (share) => (node, style) => {
  const content = inline(node, style);
  return { width: 0, draw: (canvas, x, y, room) => content.draw(canvas, x - share * content.width, y, room) };
};

/** An arrow down or up in a commutative diagram: its labels stand beside it and take no room of their own. */
function verticalArrow(node, style) {
  const isLabel = ({ classes }) => classes.some((name) => name.startsWith("cd-label-"));
  const arrow = row(node.children.filter((child) => !isLabel(child)).map((child) => boxOf(child, style)));
  const bottom = Math.max(node.depth, LINE.depth) * style.em;
  const labels = node.children.filter(isLabel).map((child) => {
    const { em } = inherit(child, style);
    const box = boxOf(child, style);
    const left = child.classes.includes("cd-label-left");
    return { box, aside: arrow.width / 2 + (left ? -0.3 * em - box.width : 0.3 * em), down: bottom - LINE.depth * em };
  });
  return {
    ...arrow,
    draw(canvas, x, y, room) {
      arrow.draw(canvas, x, y, room);
      for (const { box, aside, down } of labels) box.draw(canvas, x + aside, y + down, room);
    },
  };
}

function inline(node, style) {
  return row(node.children.map((child) => boxOf(child, style)));
}

const BOXES = {
  "vlist-t": stack,
  "frac-line": rule,
  "overline-line": rule,
  "underline-line": rule,
  "katex-hline": rule,
  "katex-hdashline": rule,
  "katex-stretchy": stretchy,
  "katex-rule": filled,
  "vertical-separator": separator,
  "katex-strut": () => space(0),
  "cd-vert-arrow": verticalArrow,
  llap: lap(1),
  clap: lap(0.5),
  rlap: lap(0),
  nulldelimiter: (_node, { em }) => space(0.12 * em),
  arraycolsep: (node, { em }) => space(ems(node.style.width) * em),
  "accent-body": (node, style) => {
    const content = inline(node, style);
    return node.classes.includes("accent-full") ? content : { ...content, width: 0 };
  },
  reflectbox: (node, style) => {
    const content = inline(node, style);
    return {
      ...content,
      draw: (canvas, x, y, room) => canvas.mirrored(x + content.width / 2, () => content.draw(canvas, x, y, room)),
    };
  },
};

function boxOf(node, parent) {
  const style = inherit(node, parent);
  const { em } = style;
  const kind = node.classes.find((name) => name in BOXES);
  let content;
  if (node.text !== undefined) content = symbol(node, style);
  else if (node.children[0]?.children && !node.children[0].classes) content = picture(node, style);
  else content = (kind ? BOXES[kind] : inline)(node, style);
  let [outLeft, outRight, inLeft, inRight] = [0, 0, 0, 0];
  for (const name of node.classes)
    if (name in SPACE) [outLeft, outRight, inLeft, inRight] = SPACE[name].map((value) => value * em);
  outLeft += ems(node.style.marginLeft) * em;
  outRight += ems(node.style.marginRight) * em;
  inLeft += ems(node.style.paddingLeft) * em;
  const right = ems(node.style.left) * em;
  const down = (ems(node.style.top) - ems(node.style.bottom)) * em;
  const shadow = node.style.textShadow?.split(" ").map((value) => ems(value) * em);
  return {
    width: outLeft + inLeft + content.width + inRight + outRight,
    full: content.full,
    flush: FLUSH[node.classes.find((name) => name in FLUSH)] ?? content.flush,
    draw(canvas, x, y, room) {
      const at = x + outLeft + inLeft + right;
      if (shadow) content.draw(canvas, at + shadow[0], y + down + shadow[1], room);
      content.draw(canvas, at, y + down, room);
    },
  };
}

const ROOT = { em: 1, family: "Main", weight: "", slant: "", color: undefined, align: 0 };

/** What a line reaches above and below its baseline at the least: a browser's line box for KaTeX's line height of 1.2. */
const LINE = { height: 0.915, depth: 0.351 };

/** The lines a formula has where \\ stands outside a table, each with its boxes and the space asked for above it. */
function linesOf(html) {
  const lines = [{ nodes: [], above: 0 }];
  for (const node of html.children) {
    if (node.classes.includes("katex-newline")) lines.push({ nodes: [], above: ems(node.style.marginTop) });
    else if (!node.classes.includes("katex-tag")) lines.at(-1).nodes.push(node);
  }
  return lines.filter(({ nodes }, index) => nodes.length || index < lines.length - 1);
}

function drawn(box) {
  const canvas = new Canvas();
  box.draw(canvas, 0, 0, box.width);
  return { width: box.width, ink: canvas.ink, inner: canvas.toString() };
}

/**
 * Sets a formula as KaTeX builds it: its body and, where it is numbered, the tag for the edge of the page. Both share
 * the baseline y = 0; height and depth say how far the body reaches above and below it.
 */
export function layOut(build, { centered = false, number = 1 } = {}) {
  let html = numbered(build(), { next: number });
  if (loadGlyphs(piecesIn(html, ROOT))) html = numbered(build(), { next: number });
  while (!html.classes.includes("katex-html")) html = html.children[0];
  let depth = -Infinity;
  const rows = linesOf(html);
  if (!rows.length) throw new Error("Formula has no geometry.");
  const lines = rows.map(({ nodes, above }) => {
    const height = Math.max(0, ...nodes.map((node) => node.height));
    const below = Math.max(0, ...nodes.map((node) => node.depth));
    const y = depth === -Infinity ? 0 : depth + above + Math.max(height, LINE.height);
    const line = { y, height, box: row(nodes.map((node) => boxOf(node, ROOT))) };
    depth = y + Math.max(below, LINE.depth);
    return { ...line, bottom: y + below };
  });
  const width = Math.max(...lines.map(({ box }) => box.width));
  const body = drawn({
    width,
    draw(canvas, x, _y, room) {
      for (const { y, box } of lines) box.draw(canvas, x + (centered ? (width - box.width) / 2 : 0), y, room);
    },
  });
  const tag = html.children.find((node) => node.classes.includes("katex-tag"));
  return {
    ...body,
    height: lines[0].height,
    depth: lines.at(-1).bottom,
    tag: tag && { ...drawn(boxOf(tag, ROOT)), height: tag.height, depth: tag.depth },
  };
}
