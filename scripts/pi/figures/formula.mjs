import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { tag } from "./primitives.mjs";

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const document = mathjax.document("", {
  InputJax: new TeX({ packages: ["base", "ams"] }),
  OutputJax: new SVG({ fontCache: "none" }),
});
/** MathJax counts a thousand units to an em. */
const UNITS = 1000;

/** A formula set by TeX as outlines, so it needs no font; its middle stands at `cx` and `cy`. */
export function formula(pal, _locale, { color = pal.ink, cx, cy, size = 18, tex }) {
  const svg = adaptor.innerHTML(document.convert(tex, { display: true }));
  const box = /viewBox="([^"]+)"/.exec(svg)[1].split(" ").map(Number);
  const [left, top, width, height] = box;
  const scale = size / UNITS;
  const place = `translate(${(cx - (left + width / 2) * scale).toFixed(2)} ${(cy - (top + height / 2) * scale).toFixed(2)}) scale(${scale})`;
  const outlines = svg
    .slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>"))
    .replace(/ data-[\w-]+="[^"]*"/g, "")
    .replaceAll('stroke="currentColor" fill="currentColor" stroke-width="0" ', "");
  return tag("g", { transform: place, fill: color }, outlines);
}
