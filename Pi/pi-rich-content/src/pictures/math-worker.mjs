import { createHash } from "node:crypto";
import { parentPort } from "node:worker_threads";
import { Resvg } from "@resvg/resvg-js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { mathjax } from "mathjax-full/js/mathjax.js";
import "mathjax-full/js/input/tex/base/BaseConfiguration.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";
import "mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js";
import "mathjax-full/js/input/tex/configmacros/ConfigMacrosConfiguration.js";
import "mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js";
import "mathjax-full/js/input/tex/braket/BraketConfiguration.js";
import "mathjax-full/js/input/tex/cancel/CancelConfiguration.js";
import "mathjax-full/js/input/tex/color/ColorConfiguration.js";
import "mathjax-full/js/input/tex/bbox/BboxConfiguration.js";
import "mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js";
import "mathjax-full/js/input/tex/cases/CasesConfiguration.js";
import "mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js";
import "mathjax-full/js/input/tex/unicode/UnicodeConfiguration.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { ByteCache, recordAttempt } from "../files/byte-cache.mjs";

// The font tables are independent of TeX state. Documents and macros stay local to a single formula.
let font;
const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
// No autoload, require, html, or external image packages. Nothing is fetched.
const packages = [
  "base",
  "ams",
  "newcommand",
  "configmacros",
  "boldsymbol",
  "braket",
  "cancel",
  "color",
  "bbox",
  "mathtools",
  "cases",
  "textmacros",
  "unicode",
];

const GEOMETRY_LIMITS = Object.freeze({
  sourceChars: 8192,
  svgChars: 1_000_000,
  entries: 1024,
  bytes: 16_000_000,
  failures: 4096,
});
// Keep only the uncolored SVG and its metrics, never a TeX document or source.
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

function geometryKey(source, mode) {
  if (typeof source !== "string" || source.length > GEOMETRY_LIMITS.sourceChars || !source.trim()) {
    throw new Error("Formula exceeds the rendering limit.");
  }
  if (mode !== "inline" && mode !== "display") throw new Error("Invalid math mode.");
  return createHash("sha256").update(`${mode}:${source.length}:`).update(source).digest("hex");
}

// Tagged/full-width layouts have percentages or no viewBox; keep the source.
function svgSize(svgNode) {
  const width = adaptor.getAttribute(svgNode, "width");
  const height = adaptor.getAttribute(svgNode, "height");
  if (
    !/^\d+(?:\.\d+)?ex$/.test(width) ||
    !/^\d+(?:\.\d+)?ex$/.test(height) ||
    !adaptor.getAttribute(svgNode, "viewBox")
  )
    throw new Error("Formula needs a container-aware layout.");
  const exWidth = Number.parseFloat(width);
  const exHeight = Number.parseFloat(height);
  const viewBox = adaptor.getAttribute(svgNode, "viewBox").split(/\s+/u).map(Number);
  if (
    !Number.isFinite(exWidth) ||
    !Number.isFinite(exHeight) ||
    viewBox.length !== 4 ||
    viewBox.some((value) => !Number.isFinite(value)) ||
    viewBox[2] <= 0 ||
    viewBox[3] <= 0
  ) {
    throw new Error("Formula has no usable view box.");
  }
  return { exWidth, exHeight, viewBox };
}

function typesetGeometry(source, mode) {
  // A fresh input jax prevents macros and equation counters leaking between messages.
  const input = new TeX({
    packages,
    maxBuffer: 16384,
    maxMacros: 1000,
    formatError(_jax, error) {
      throw error;
    },
  });
  const output = new SVG({ fontCache: "none", font });
  font ??= output.font;
  const document = mathjax.document("", { InputJax: input, OutputJax: output });
  // Fixed metrics make the paths independent of theme, screen and font size.
  const node = document.convert(source, { display: mode === "display", em: 16, ex: 8 });
  // Inline MathJax can silently omit a tag rather than emit a percentage-width
  // SVG. Check parsed tag state too, including tags introduced through macros.
  const tags = input.parseOptions.tags;
  if ([tags.currentTag, ...tags.history].some((tag) => tag.tag != null && !tag.noTag)) {
    throw new Error("Formula needs a container-aware layout.");
  }
  const svgNode = adaptor.firstChild(node);
  // Unknown glyphs become font-dependent SVG text. Reject them rather than
  // replacing intact source/Unicode with an image silently missing characters.
  if (adaptor.tags(svgNode, "text").length) throw new Error("Formula needs an unavailable font.");
  const { exWidth, exHeight, viewBox } = svgSize(svgNode);
  // Table separators, frames, and dashed lines depend on these rules. An SVG
  // fragment without its stylesheet can silently lose mathematical notation.
  const styles = output.styleSheet(document);
  if (styles) adaptor.append(svgNode, styles);
  const svg = adaptor.outerHTML(svgNode);
  if (svg.length > GEOMETRY_LIMITS.svgChars) throw new Error("Formula exceeds the SVG limit.");
  const inner = adaptor.innerHTML(svgNode);
  return { exWidth, exHeight, viewBox, svg, inner, bytes: 2 * (svg.length + inner.length) };
}

function geometryFor(source, mode) {
  const key = geometryKey(source, mode);
  const cached = geometries.entry(key);
  if (cached) {
    geometryHits++;
    return cached.value;
  }
  if (failed.has(key)) throw new Error("Formula cannot be typeset.");
  geometryTypesets++;
  try {
    const geometry = typesetGeometry(source, mode);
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

export function typesetSvg({ source, foreground, emPx, mode = "display" }) {
  if (!validForeground(foreground) || !Number.isFinite(emPx) || emPx < 8 || emPx > 64) {
    throw new Error("Invalid rendering parameters.");
  }
  const geometry = geometryFor(source, mode);
  // Render at 2x resolution. The adapter scales back to terminal-cell dimensions.
  const widthPx = Math.max(1, Math.ceil(geometry.exWidth * emPx));
  const heightPx = Math.max(1, Math.ceil(geometry.exHeight * emPx));
  if (!Number.isFinite(widthPx * heightPx) || widthPx > 8192 || heightPx > 4096 || widthPx * heightPx > 4_000_000) {
    throw new Error("Typeset formula exceeds the pixel limit.");
  }
  const svg = geometry.svg
    .replace(/\bwidth="[^"]*"/, `width="${widthPx}"`)
    .replace(/\bheight="[^"]*"/, `height="${heightPx}"`)
    .replaceAll("currentColor", foreground);
  return {
    svg,
    widthPx,
    heightPx,
    viewBox: [...geometry.viewBox],
    inner: geometry.inner.replaceAll("currentColor", foreground),
  };
}

const MAX_CELL_CANVAS = 4096;
const MAX_CELL_AREA = 4_000_000;
const MAX_PLACEHOLDER_DIMENSION = 297;

// MathJax gives us the baseline in its view box. Keep it aligned with the surrounding prose.
export function typesetCells(request) {
  const params = cellParameters(request);
  const { viewBox, inner } = geometryFor(params.source, params.mode);
  const [boxX, boxY, boxWidth, boxHeight] = viewBox;
  const extent = formulaExtent(viewBox, params.mode);
  const inline = params.mode === "inline";
  const baseline = Math.round(params.cellHeightPx * 0.78);
  const { scale, rows } = cellScale(extent, params, baseline);
  const columns = Math.max(1, Math.min(params.maxColumns, Math.ceil((extent.widthEm * scale) / params.cellWidthPx)));
  const { dpr, canvasWidth, canvasHeight } = cellCanvas(columns, rows, params);
  const inkWidth = extent.widthEm * scale * dpr;
  const inkHeight = extent.heightEm * scale * dpr;
  const x = (canvasWidth - inkWidth) / 2;
  const y = inline ? baseline * dpr + (boxY / 1000) * scale * dpr : (canvasHeight - inkHeight) / 2;
  const round = (value) => Math.round(value * 1000) / 1000;
  const svgNs = ["http:", "", "www.w3.org", "2000", "svg"].join("/");
  const outer =
    `<svg xmlns="${svgNs}" width="${canvasWidth}" height="${canvasHeight}" ` +
    `viewBox="0 0 ${canvasWidth} ${canvasHeight}"><svg x="${round(x)}" y="${round(y)}" ` +
    `width="${round(inkWidth)}" height="${round(inkHeight)}" ` +
    `viewBox="${boxX} ${boxY} ${boxWidth} ${boxHeight}">${inner.replaceAll("currentColor", params.foreground)}</svg></svg>`;
  const png = new Resvg(outer, { font: { loadSystemFonts: false } }).render().asPng();
  if (png.byteLength > 2_000_000) throw new Error("Typeset formula exceeds the image limit.");
  return {
    data: Buffer.from(png).toString("base64"),
    widthPx: canvasWidth,
    heightPx: canvasHeight,
    columns,
    rows,
    baselinePx: Math.round(y - (boxY / 1000) * scale * dpr),
  };
}

const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

function cellParameters(request) {
  const { source, foreground, mode, cellWidthPx, cellHeightPx } = request;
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
  return { source, foreground, mode, cellWidthPx, cellHeightPx, maxColumns, maxRows };
}

function formulaExtent(viewBox, mode) {
  const [boxX, boxY, boxWidth, boxHeight] = viewBox;
  const widthEm = boxWidth / 1000;
  const heightEm = boxHeight / 1000;
  const aboveEm = Math.max(0, -boxY / 1000);
  const belowEm = Math.max(0, (boxY + boxHeight) / 1000);
  if (!(widthEm > 0) || !(heightEm > 0) || aboveEm + belowEm <= 0) throw new Error("Formula has no geometry.");
  if (mode === "display" && (boxX !== 0 || aboveEm + belowEm < heightEm - 1e-6)) {
    // MathJax occasionally emits a non-zero x origin for labelled layouts;
    // there is no container-aware layout for those yet.
    throw new Error("Formula needs a container-aware layout.");
  }
  return { widthEm, heightEm, aboveEm, belowEm };
}

function cellScale(extent, params, baseline) {
  const inline = params.mode === "inline";
  const usableWidth = Math.max(1, params.maxColumns * params.cellWidthPx - 1);
  let scale = params.cellHeightPx * (inline ? 0.95 : 1);
  scale = Math.min(scale, usableWidth / extent.widthEm);
  if (inline) {
    const above = Math.max(1, baseline - 1);
    const below = Math.max(1, params.cellHeightPx - baseline - 1);
    scale = Math.min(scale, above / Math.max(extent.aboveEm, 0.01), below / Math.max(extent.belowEm, 0.01));
    // A sub-pixel formula is not an improvement over Pi's Unicode text.
    if (scale < params.cellHeightPx * 0.45) throw new Error("Inline formula would be illegible.");
    return { scale, rows: 1 };
  }
  scale = Math.min(scale, (params.maxRows * params.cellHeightPx - 1) / extent.heightEm);
  return {
    scale,
    rows: Math.max(1, Math.min(params.maxRows, Math.ceil((extent.heightEm * scale) / params.cellHeightPx))),
  };
}

function cellCanvas(columns, rows, params) {
  for (const dpr of [2, 1]) {
    const canvasWidth = Math.round(columns * params.cellWidthPx * dpr);
    const canvasHeight = Math.round(rows * params.cellHeightPx * dpr);
    if (Math.max(canvasWidth, canvasHeight) <= MAX_CELL_CANVAS && canvasWidth * canvasHeight <= MAX_CELL_AREA) {
      return { dpr, canvasWidth, canvasHeight };
    }
  }
  throw new Error("Formula canvas exceeds the pixel limit.");
}

export function typeset(request) {
  const { svg, widthPx, heightPx } = typesetSvg(request);
  const png = new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng();
  if (png.byteLength > 2_000_000) throw new Error("Typeset formula exceeds the image limit.");
  return { data: Buffer.from(png).toString("base64"), widthPx, heightPx };
}

parentPort?.on("message", ({ id, request }) => {
  try {
    parentPort.postMessage({
      id,
      result: request?.cells ? typesetCells({ ...request, ...request.cells }) : typeset(request),
    });
  } catch {
    // Never copy formula content into diagnostics, logs, or session entries.
    parentPort.postMessage({ id, error: "Formula could not be typeset; using the native text fallback." });
  }
});
