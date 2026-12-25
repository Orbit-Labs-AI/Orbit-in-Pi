import assert from "node:assert/strict";
import { stripVTControlCharacters as strip } from "node:util";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { piVersion, plainTheme, tui } from "./host.mjs";
import { wholePictures } from "./pictures.mjs";

const typeset = new Map();
const requestOf = (data) => {
  const [key] = [...typeset].find(([, picture]) => picture?.data === data);
  const { source, number } = JSON.parse(key);
  return { source, number };
};
/** The picture of a request, or nothing where the worker would report an error. */
function pictureOf(request) {
  const key = JSON.stringify(request);
  if (!typeset.has(key)) {
    try {
      typeset.set(key, typesetCells({ ...request, ...request.cells }));
    } catch {
      typeset.set(key, undefined);
    }
  }
  return typeset.get(key);
}

/** The adapter in a terminal that shows pictures as cells, with formulas typeset at once and what it writes recorded. */
export function formulas(t, overrides = {}, host = tui) {
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  const oldProgram = process.env.TERM_PROGRAM;
  const oldWindow = process.env.KITTY_WINDOW_ID;
  process.env.TERM_PROGRAM = "Ghostty";
  delete process.env.KITTY_WINDOW_ID;
  const writes = [];
  // Ready: whether there are pictures, or the set of sources whose picture is there while the others are on their way.
  const state = { ready: true, requests: [], warning: 0 };
  const adapter = installAdapter(host, piVersion, {
    enabled: () => true,
    images: () => true,
    foreground: () => "#dddddd",
    placeholders: () => true,
    sequence: (text) => writes.push(text),
    math: (request) => {
      state.requests.push(request);
      if (state.ready instanceof Set && !state.ready.has(request.source)) return "waiting";
      return state.ready ? pictureOf(request) : undefined;
    },
    warn: () => state.warning++,
    ...overrides,
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(oldCaps);
    if (oldProgram === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = oldProgram;
    if (oldWindow === undefined) delete process.env.KITTY_WINDOW_ID;
    else process.env.KITTY_WINDOW_ID = oldWindow;
  });
  const markdown = (source, options = {}) => {
    const context = { messageType: "assistant", isStreaming: false, availableWidth: 80, ...options.context };
    return new tui.Markdown(source, options.padding ?? 0, 0, options.theme ?? plainTheme, options.style, {
      ...options.native,
      transform: (value) => adapter.transform(value, context),
    });
  };
  /** Checks drawn rows: none too wide, and every picture in one piece. Each comes with the request it answers. */
  const inspect = async (lines, width) => {
    await Promise.resolve();
    for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `${width}: ${strip(line)}`);
    const pictures = wholePictures(lines, writes).map(({ data, ...size }) => ({ ...size, ...requestOf(data) }));
    return { lines, rows: drawn(lines), pictures };
  };
  const show = (source, width, options) => inspect(markdown(source, options).render(width), width);
  return { adapter, markdown, inspect, show, state, writes };
}

/** Rows as text, # for a cell of a picture. */
const drawn = (lines) =>
  lines.map((line) =>
    strip(line)
      .replace(/\u{10eeee}\p{M}*/gu, "#")
      .trimEnd(),
  );

/** Formulas of one row and of several. */
export const SMALL = "$x$";
export const FORMULA = "$a+b$";
export const TALL = String.raw`$\displaystyle\sum_{n=1}^{\infty}\frac{1}{n^2}$`;
