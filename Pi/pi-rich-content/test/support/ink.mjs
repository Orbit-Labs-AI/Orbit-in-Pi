import { Resvg } from "@resvg/resvg-js";

const drawn = (data, width, height) =>
  new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<image href="data:image/png;base64,${data}" width="${width}" height="${height}"/></svg>`,
    { font: { loadSystemFonts: false } },
  ).render().pixels;

/** How much of its color the ink of a picture has on a screen, where most of a thin stroke is the edge of one. */
export function strengthOf({ data, columns, rows }, cellWidthPx, cellHeightPx) {
  const alphas = drawn(data, columns * cellWidthPx, rows * cellHeightPx).filter(
    (alpha, at) => at % 4 === 3 && alpha > 12,
  );
  return alphas.reduce((sum, alpha) => sum + alpha, 0) / alphas.length / 255;
}

/** Where a typeset picture has ink: its rows and columns that have some, and those that are full of it. */
export function inkOf({ data, widthPx: width, heightPx: height }) {
  const pixels = drawn(data, width, height);
  const inked = (x, y) => pixels[(y * width + x) * 4 + 3] > 8;
  const range = (length) => Array.from({ length }, (_, index) => index);
  const columns = range(width).filter((x) => range(height).some((y) => inked(x, y)));
  const rows = range(height).filter((y) => columns.some((x) => inked(x, y)));
  return {
    columns,
    rows,
    full: {
      columns: columns.filter((x) => rows.every((y) => inked(x, y))),
      rows: rows.filter((y) => columns.every((x) => inked(x, y))),
    },
  };
}
