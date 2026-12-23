import { readFileSync } from "node:fs";

/** Orbit's mark seen from above, from the same files as the one on the front page: it is never drawn a second time. */
export function logo(theme, { size, x, y }) {
  const svg = readFileSync(new URL(`../../../assets/orbit.${theme}.svg`, import.meta.url), "utf8");
  const side = Number(/viewBox="0 0 (\d+) /.exec(svg)?.[1]);
  const mark = /<defs>.*(?=<\/svg>)/s.exec(svg)?.[0];
  if (!side || !mark) throw new Error(`assets/orbit.${theme}.svg is not the drawing this expects.`);
  return `<g transform="translate(${x} ${y}) scale(${(size / side).toFixed(5)})">${mark}</g>`;
}
