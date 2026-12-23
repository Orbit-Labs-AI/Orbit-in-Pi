/** Turns figure descriptions into validated, static, dual-theme bilingual SVGs. */
import { banner, bell, card, chip, dot, key, meter, pointer, textBox, windowFrame } from "./components.mjs";
import { formula } from "./formula.mjs";
import { PAGE } from "./grid.mjs";
import { arrow, rule, svgDocument, text } from "./primitives.mjs";
import { palette } from "./theme.mjs";

const PARTS = {
  arrow,
  banner,
  bell,
  card,
  chip,
  dot,
  formula,
  key,
  meter,
  pointer,
  rule,
  text,
  textBox,
  windowFrame,
};
const LOCALES = Object.freeze(["en", "zh-CN"]);
const THEMES = Object.freeze(["light", "dark"]);

const sizeOf = ({ height = 420, width = PAGE.width }) => ({ height, width });

/** Validates that a generated SVG is safe for GitHub and npm <img> rendering. */
export function validateSvg(svg, label = "figure") {
  if (!/^<svg\b/.test(svg) || !svg.trimEnd().endsWith("</svg>"))
    throw new Error(`${label}: output is not a complete <svg> document.`);
  if (/<script\b/i.test(svg)) throw new Error(`${label}: SVG must not contain <script>.`);
  if (/https?:\/\//i.test(svg.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, "")))
    throw new Error(`${label}: SVG must not reference external URLs.`);
  if (!/<title\b[^>]*>[^<]+<\/title>/.test(svg)) throw new Error(`${label}: SVG must include a non-empty <title>.`);
}

/** Renders one figure spec for a given tool accent, locale ("en" | "zh-CN") and theme ("light" | "dark"). */
export function renderFigure(spec, { tool, locale = "en", theme = "light" } = {}) {
  if (typeof spec.render !== "function") {
    throw new Error(`Figure "${spec.id}" must provide render(ctx).`);
  }
  const label = `${spec.id}.${locale}.${theme}.svg`;
  const pal = { ...palette(spec.accent ?? tool, theme), figure: label };
  const parts = Object.entries(PARTS).map(([name, part]) => [name, (options) => part(pal, locale, options)]);
  const body = spec.render({ pal, ...Object.fromEntries(parts) });
  const svg = svgDocument({ ...spec, ...sizeOf(spec), locale, pal, body });
  validateSvg(svg, label);
  return svg;
}

/** Renders every figure in a figures module across all locales and themes. */
export function renderAll(figures, { tool, locales = LOCALES, themes = THEMES } = {}) {
  const list = Array.isArray(figures) ? figures : (figures?.figures ?? figures?.default);
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("docs/figures.mjs must export a non-empty array of figure descriptions.");
  }
  const seen = new Set();
  const outputs = [];
  for (const spec of list) {
    if (!spec?.id || !/^[a-z0-9][a-z0-9-]*$/.test(spec.id)) {
      throw new Error(`Invalid figure id: ${String(spec?.id)}`);
    }
    if (seen.has(spec.id)) throw new Error(`Duplicate figure id: ${spec.id}`);
    seen.add(spec.id);
    for (const locale of locales) {
      for (const theme of themes) {
        const filename = `${spec.id}.${locale}.${theme}.svg`;
        outputs.push({
          filename,
          svg: renderFigure(spec, { tool, locale, theme }),
          size: sizeOf(spec),
          preview: spec.preview === true && locale === "en" && theme === "light",
        });
      }
    }
  }
  return outputs;
}
