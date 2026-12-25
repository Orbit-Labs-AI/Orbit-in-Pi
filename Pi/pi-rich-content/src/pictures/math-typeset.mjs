import { createHash } from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import katex from "katex";
import { ByteCache, recordAttempt } from "../files/byte-cache.mjs";
import { UNITS } from "./formula-fonts.mjs";
import { layOut } from "./formula-layout.mjs";
import { latexCommands } from "./latex-commands.mjs";

const GEOMETRY_LIMITS = Object.freeze({
  sourceChars: 8192,
  svgChars: 1_000_000,
  entries: 1024,
  bytes: 16_000_000,
  failures: 4096,
});
// Keep only the uncolored drawing and its metrics, never a tree or a source.
const geometries = new ByteCache(GEOMETRY_LIMITS.entries, GEOMETRY_LIMITS.bytes);
const failed = new Set();
let geometryHits = 0;
let geometryTypesets = 0;

export function geometryCacheStatus() {
  return {
    cached: geometries.size,
    bytes: geometries.bytes,
    failed: failed.size,
    hits: geometryHits,
    typesets: geometryTypesets,
    limits: { ...GEOMETRY_LIMITS },
  };
}

function geometryKey(source, mode, number) {
  if (typeof source !== "string" || source.length > GEOMETRY_LIMITS.sourceChars || !source.trim()) {
    throw new Error("Formula exceeds the rendering limit.");
  }
  if (mode !== "inline" && mode !== "display") throw new Error("Invalid math mode.");
  return createHash("sha256").update(`${mode}:${number}:${source.length}:`).update(source).digest("hex");
}

/** TeX pads limits by this much, in ems. An empty edge as small as that must not cost a formula another row. */
const PADDING = 0.1;

/** A part of a formula with the space it takes around its origin on the baseline, ink that leaves its box included. */
function measured({ width, height, depth, ink: [left, top, right, bottom], inner }) {
  const x = Math.min(0, left);
  const above = Math.max(height - PADDING, -top);
  const part = {
    inner,
    x,
    above,
    width: Math.max(width, right) - x,
    height: above + Math.max(depth - PADDING, bottom),
  };
  if (!(part.width > 0) || !(part.height > 0) || !Number.isFinite(part.width * part.height))
    throw new Error("Formula has no geometry.");
  return part;
}

function typesetGeometry(source, mode, number) {
  const display = mode === "display";
  const build = () =>
    katex.__renderToHTMLTree(source, {
      displayMode: display,
      throwOnError: true,
      strict: false,
      trust: true,
      macros: latexCommands(),
    });
  const { tag, ...body } = layOut(build, { centered: display, number });
  const size = body.inner.length + (tag?.inner.length ?? 0);
  if (size > GEOMETRY_LIMITS.svgChars) throw new Error("Formula exceeds the SVG limit.");
  return { body: measured(body), tag: tag && measured(tag), bytes: 2 * size };
}

function geometryFor(source, mode, number = 1) {
  const key = geometryKey(source, mode, number);
  const cached = geometries.entry(key);
  if (cached) {
    geometryHits++;
    return cached.value;
  }
  if (failed.has(key)) throw new Error("Formula cannot be typeset.");
  geometryTypesets++;
  try {
    const geometry = typesetGeometry(source, mode, number);
    geometries.set(key, geometry, geometry.bytes);
    return geometry;
  } catch (error) {
    recordAttempt(failed, key, GEOMETRY_LIMITS.failures);
    throw error;
  }
}

function validForeground(foreground) {
  return typeof foreground === "string" && /^#[\da-f]{6}$/i.test(foreground);
}

/** Draws parts of a formula on a canvas; each has its scale in pixels per em and the place of its origin. */
function drawing(widthPx, heightPx, { parts, foreground }) {
  const round = (value) => Math.round(value * 1000) / 1000;
  const body = parts.map(
    ({ inner, x, y, scale }) =>
      `<g transform="translate(${round(x)} ${round(y)}) scale(${scale / UNITS})">${inner.replaceAll("currentColor", foreground)}</g>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" stroke-linejoin="round">${body.join("")}</svg>`;
}

// A drawing holds outlines only, so no font is loaded to rasterize it.
const PATHS_ONLY = { font: { loadSystemFonts: false } };

function pngData(svg, options) {
  const png = new Resvg(svg, options).render().asPng();
  if (png.byteLength > 2_000_000) throw new Error("Typeset formula exceeds the image limit.");
  return png.toString("base64");
}

/** The least space between a formula and its number, beside it and on a line below, in ems. */
const TAG_GAP = 1;
const LINE_GAP = 0.2;
/** Twice the terminal's resolution, and a little larger than the text around it. */
const NATURAL_SCALE = 2 * 1.13;

/** A formula at its natural size, for terminals that place an image but no cells; a number stands beside it. */
export function typesetSvg({ source, foreground, emPx, mode = "display", number }) {
  if (!validForeground(foreground) || !Number.isFinite(emPx) || emPx < 8 || emPx > 64) {
    throw new Error("Invalid rendering parameters.");
  }
  const { body, tag } = geometryFor(source, mode, number);
  const above = Math.max(body.above, tag?.above ?? 0);
  const below = Math.max(body.height - body.above, tag ? tag.height - tag.above : 0);
  const width = body.width + (tag ? TAG_GAP + tag.width : 0);
  const scale = NATURAL_SCALE * emPx;
  const widthPx = Math.max(1, Math.ceil(width * scale));
  const heightPx = Math.max(1, Math.ceil((above + below) * scale));
  if (!Number.isFinite(widthPx * heightPx) || widthPx > 8192 || heightPx > 4096 || widthPx * heightPx > 4_000_000) {
    throw new Error("Typeset formula exceeds the pixel limit.");
  }
  const parts = [{ inner: body.inner, x: -body.x * scale, y: above * scale, scale }];
  if (tag) parts.push({ inner: tag.inner, x: (width - tag.width - tag.x) * scale, y: above * scale, scale });
  return { svg: drawing(widthPx, heightPx, { parts, foreground }), widthPx, heightPx };
}

export function typeset(request) {
  const { svg, widthPx, heightPx } = typesetSvg(request);
  return { data: pngData(svg, PATHS_ONLY), widthPx, heightPx };
}

const MAX_CELL_CANVAS = 4096;
const MAX_CELL_AREA = 4_000_000;
const MAX_PLACEHOLDER_DIMENSION = 297;
const BASELINE = 0.78;

export function typesetCells(request) {
  const params = cellParameters(request);
  const { source, mode } = params;
  const { columns, rows, scale, places } =
    mode === "inline" ? inTextOrOnItsOwn(source, params) : onItsOwn(geometryFor(source, mode, params.number), params);
  const { dpr, widthPx, heightPx } = cellCanvas(columns, rows, params);
  const parts = places.map(({ part, x, y }) => ({
    inner: part.inner,
    x: (x - part.x * scale) * dpr,
    y: (y + part.above * scale) * dpr,
    scale: scale * dpr,
  }));
  const rasterize = request.rasterize ?? pngData;
  return {
    data: rasterize(drawing(widthPx, heightPx, { parts, foreground: params.foreground }), PATHS_ONLY),
    widthPx,
    heightPx,
    columns,
    rows,
    baselinePx: Math.round(parts[0].y),
  };
}

const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

function cellParameters(request) {
  const { source, number, foreground, mode, cellWidthPx, cellHeightPx } = request;
  const maxColumns = Math.floor(Number(request.maxColumns));
  const maxRows = Math.floor(Number(request.maxRows));
  if (
    !inRange(cellWidthPx, 4, 256) ||
    !inRange(cellHeightPx, 4, 256) ||
    !inRange(maxColumns, 1, MAX_PLACEHOLDER_DIMENSION) ||
    !inRange(maxRows, 1, MAX_PLACEHOLDER_DIMENSION) ||
    (mode !== "inline" && mode !== "display") ||
    !validForeground(foreground)
  ) {
    throw new Error("Invalid cell rendering parameters.");
  }
  return { source, number, foreground, mode, cellWidthPx, cellHeightPx, maxColumns, maxRows };
}

const cellsFor = (pixels, cell, most) => Math.max(1, Math.min(most, Math.ceil(pixels / cell)));
const usableWidth = ({ maxColumns, cellWidthPx }) => Math.max(1, maxColumns * cellWidthPx - 1);

/** How far the baseline of a formula may leave the one of the prose to make room for a denominator, in rows. */
const SHIFT = 0.15;
/** The least size of a formula within a line, in rows: below it the letters of a fraction are too small to read. */
const LEGIBLE = 0.6;
/** Below this a formula is no use in rows of its own either, as in a narrow column: its text can wrap there. */
const LEAST = 0.45;

/** A formula within a line of text, one row high; nothing if it would be too small or too wide there. */
function inText({ body }, params) {
  const { cellWidthPx, cellHeightPx } = params;
  const prose = Math.round(cellHeightPx * BASELINE);
  const above = Math.max(body.above, 0.01);
  const below = Math.max(body.height - body.above, 0.01);
  const scale = Math.min(
    cellHeightPx * 0.95,
    (prose - 1) / above,
    (cellHeightPx - 1 - prose + cellHeightPx * SHIFT) / below,
    (cellHeightPx - 2) / (above + below),
  );
  const columns = Math.ceil((body.width * scale) / cellWidthPx);
  if (scale < cellHeightPx * LEGIBLE || columns > params.maxColumns) return undefined;
  const baseline = Math.min(prose, cellHeightPx - 1 - below * scale);
  const x = (columns * cellWidthPx - body.width * scale) / 2;
  return { columns, rows: 1, scale, places: [{ part: body, x, y: baseline - body.above * scale }] };
}

/** An inline formula that is no use within a line gets rows of its own, as if it had been written as a display. */
function inTextOrOnItsOwn(source, params) {
  const line = forDisplayOnly(source) ? undefined : inText(geometryFor(source, "inline"), params);
  if (line) return line;
  const own = params.maxRows > 1 ? onItsOwn(geometryFor(source, "display", params.number), params) : undefined;
  if (!own || own.scale < params.cellHeightPx * LEAST) throw new Error("Inline formula would be illegible.");
  return own;
}

/** KaTeX refuses a number and the environments that number their lines outside a display. */
const forDisplayOnly = (source) =>
  /\\(?:tag(?![a-zA-Z])|begin\s*\{(?:equation|align|gather|alignat|flalign|x?xalignat|eqnarray|multline|displaymath|CD)\*?\})/u.test(
    source,
  );

/** A formula with rows of its own. */
function onItsOwn({ body, tag }, params) {
  const { cellWidthPx, cellHeightPx, maxColumns, maxRows } = params;
  const place = tag
    ? withNumber(body, tag, usableWidth(params) / cellHeightPx)
    : { ...body, places: [{ part: body, x: 0, y: 0 }] };
  const scale = Math.min(cellHeightPx, usableWidth(params) / place.width, (maxRows * cellHeightPx - 1) / place.height);
  const columns = cellsFor(place.width * scale, cellWidthPx, maxColumns);
  const rows = cellsFor(place.height * scale, cellHeightPx, maxRows);
  const left = (columns * cellWidthPx - place.width * scale) / 2;
  const top = (rows * cellHeightPx - place.height * scale) / 2;
  return {
    columns,
    rows,
    scale,
    places: place.places.map(({ part, x, y }) => ({ part, x: left + x * scale, y: top + y * scale })),
  };
}

/**
 * The number stands at the right edge, on the baseline of its formula. The formula stays in the middle of the line
 * while there is room, then gives way to the left; where both don't fit, the number gets a line of its own.
 */
function withNumber(body, tag, room) {
  const beside = body.width + TAG_GAP + tag.width;
  if (beside > room && tag.height < 2) {
    const width = Math.max(room, body.width, tag.width);
    const y = body.height + LINE_GAP;
    return {
      width,
      height: y + tag.height,
      places: [
        { part: body, x: (width - body.width) / 2, y: 0 },
        { part: tag, x: width - tag.width, y },
      ],
    };
  }
  const width = Math.max(room, beside);
  const above = Math.max(body.above, tag.above);
  return {
    width,
    height: above + Math.max(body.height - body.above, tag.height - tag.above),
    places: [
      { part: body, x: Math.min((width - body.width) / 2, width - beside), y: above - body.above },
      { part: tag, x: width - tag.width, y: above - tag.above },
    ],
  };
}

/** Two pixels for each of the terminal make sharp edges. A picture too large for that gets one, or what it can have. */
function cellCanvas(columns, rows, params) {
  const [width, height] = [columns * params.cellWidthPx, rows * params.cellHeightPx];
  const most = Math.min(MAX_CELL_CANVAS / Math.max(width, height), Math.sqrt(MAX_CELL_AREA / (width * height)));
  const dpr = most >= 2 ? 2 : Math.min(1, most);
  return { dpr, widthPx: Math.floor(width * dpr), heightPx: Math.floor(height * dpr) };
}
