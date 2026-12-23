import assert from "node:assert/strict";

/** What text needs to be read without effort, by the guidelines for accessible pages. */
const READABLE = 4.5;

/**
 * The terminals the tests assume. White is what Pi takes for a light one that names no colors. For a dark one Pi takes
 * black; light text is harder to read on this grey, so what passes here passes there.
 */
const TERMINALS = {
  light: { background: [255, 255, 255], text: [0, 0, 0] },
  dark: { background: [30, 30, 30], text: [229, 229, 229] },
};

const PLAIN = { color: undefined, background: undefined };

/** The style after the parameters of one escape sequence. */
function styled(style, parameters) {
  const codes = parameters ? parameters.split(/[;:]/).map(Number) : [0];
  let next = { ...style };
  while (codes.length) {
    const code = codes.shift();
    if (code === 0) next = { ...PLAIN };
    else if (code === 39) next.color = undefined;
    else if (code === 49) next.background = undefined;
    else if (code === 38 || code === 48) {
      assert.equal(codes.shift(), 2, "a color of the terminal's own palette, whose contrast nobody knows");
      next[code === 38 ? "color" : "background"] = codes.splice(0, 3);
    } else assert.ok(code < 30, "a color of the terminal's own palette, whose contrast nobody knows");
  }
  return next;
}

function luminance(color) {
  const [red, green, blue] = color.map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The words on a screen that are too pale for a terminal with this theme, each with its contrast. */
export function paleWords(ansi, theme) {
  const { background, text } = TERMINALS[theme];
  const pale = new Map();
  let style = PLAIN;
  for (const [, parameters, run] of ansi.matchAll(/\x1b\[([\d;:]*)m|([^\x1b]+)/g)) {
    if (run === undefined) {
      style = styled(style, parameters);
      continue;
    }
    const ratio = contrast(style.color ?? text, style.background ?? background);
    if (ratio < READABLE) for (const word of run.match(/[\p{L}\p{N}][^\s─]*/gu) ?? []) pale.set(word, ratio.toFixed(2));
  }
  return Object.fromEntries(pale);
}
