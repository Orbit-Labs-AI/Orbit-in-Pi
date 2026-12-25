import { BAR } from "./components.mjs";
import { pictureCell } from "./graphics.mjs";
import { PAGE } from "./grid.mjs";
import { logo } from "./logo.mjs";
import { palette } from "./theme.mjs";

/** The size of a cell in CSS pixels. */
export const CELL = { width: 9, height: 18 };
/** The title bar has room for the logo, so it is higher than in a drawing. */
const TITLE_BAR = BAR + 10;
const LOGO = 36;
/** The terminal in the colors of the drawings: a white page, or the night of the logo. */
const THEMES = Object.fromEntries(
  ["light", "dark"].map((theme) => {
    const { body, canvas, card } = palette(undefined, theme);
    return [theme, { text: body, ground: theme === "dark" ? canvas : card }];
  }),
);
const BASIC = [
  "#1d232e #e0626c #7fb77a #d9a94e #6a9fe8 #b98ae0 #55b3b8 #c9d0dc #5c667a #f07f88 #9ccf97 #ecc06d #8bb8f5 #cfa6f0 #76cdd2 #f1f4f9",
  "#1f2733 #c23b45 #2f7d3a #9a6700 #2f62c9 #7c3fb8 #16777d #57606f #7a8496 #d64550 #3b8f47 #ad7510 #3f73da #8d50c9 #1f878e #2b3442",
].map((list) => list.split(" "));
const STEPS = [0, 95, 135, 175, 215, 255];

const hex = (value) => `#${value.toString(16).padStart(6, "0")}`;

function paletteColor(index, theme) {
  if (index < 16) return BASIC[theme === "dark" ? 0 : 1][index];
  if (index >= 232) return hex((8 + (index - 232) * 10) * 0x010101);
  const cube = index - 16;
  return hex((STEPS[Math.trunc(cube / 36)] << 16) | (STEPS[Math.trunc(cube / 6) % 6] << 8) | STEPS[cube % 6]);
}

const escape = (text) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

function styleOf(cell, theme) {
  const color = (kind) => {
    const value = cell[`get${kind}Color`]();
    if (cell[`is${kind}RGB`]()) return hex(value);
    return cell[`is${kind}Palette`]() ? paletteColor(value, theme) : undefined;
  };
  let [text, ground] = [color("Fg"), color("Bg")];
  if (cell.isInverse()) [text, ground] = [ground ?? THEMES[theme].ground, text ?? THEMES[theme].text];
  return [
    text && `color:${text}`,
    ground && `background:${ground}`,
    cell.isBold() && "font-weight:700",
    cell.isItalic() && "font-style:italic",
    cell.isDim() && "opacity:.62",
    cell.isUnderline() && "text-decoration:underline;text-underline-offset:3px",
    cell.isStrikethrough() && "text-decoration:line-through",
  ]
    .filter(Boolean)
    .join(";");
}

/** The cells of the terminal: runs of plain letters together, everything else in a box of its own width. */
function* cellsOf(terminal, graphics, theme) {
  const buffer = terminal.buffer.active;
  for (let row = 0; row < terminal.rows; row++) {
    const line = buffer.getLine(buffer.viewportY + row);
    let run;
    for (let column = 0; column < terminal.cols; column++) {
      const cell = line?.getCell(column);
      const text = cell?.getChars() ?? "";
      if (!cell || cell.getWidth() === 0) continue;
      const part = pictureCell(text);
      if (part) {
        if (run) yield run;
        yield { row, column, width: 1, picture: { id: graphics.ids.get(cell.getFgColor()), ...part } };
        run = undefined;
        continue;
      }
      const style = styleOf(cell, theme);
      const plain = /^[\x20-\x7e]?$/.test(text);
      if (run && plain && run.style === style) {
        run.text += text || " ";
        run.width++;
        continue;
      }
      if (run) yield run;
      run = { row, column, width: cell.getWidth(), style, text: text || " " };
      if (!plain) {
        yield run;
        run = undefined;
      }
    }
    if (run) yield run;
  }
}

/** Placeholder cells of one row that show neighboring parts of one picture, as one box: hundreds would show seams. */
function joined(cells) {
  const out = [];
  for (const cell of cells) {
    const last = out.at(-1);
    const next =
      last?.picture &&
      cell.picture?.id === last.picture.id &&
      cell.row === last.row &&
      cell.column === last.column + last.width &&
      cell.picture.row === last.picture.row &&
      cell.picture.column === last.picture.column + last.width;
    if (next) last.width++;
    else out.push(cell.picture ? { ...cell } : cell);
  }
  return out;
}

/** A page that shows what a terminal shows, pictures included, in a window of its own. */
export function screenPage({ terminal, graphics, theme, title }) {
  const { ground, text } = THEMES[theme];
  const { line, lineStrong, muted, well } = palette(undefined, theme);
  const { bar, unit } = frameSize(terminal.cols);
  const mark = LOGO * unit;
  const box = (left, top, columns, rows) =>
    `left:${left * CELL.width}px;top:${top * CELL.height}px;width:${columns * CELL.width}px;height:${rows * CELL.height}px`;
  const image = (id, place, size, offset) =>
    `<i style="${place};background:url(data:image/png;base64,${graphics.pictures.get(id).toString("base64")}) ${-offset.x}px ${-offset.y}px/${size.width}px ${size.height}px no-repeat"></i>`;
  const drawn = joined([...cellsOf(terminal, graphics, theme)]).map((cell) => {
    if (!cell.picture) {
      if (!cell.text.trim() && !cell.style.includes("background")) return "";
      return `<b style="${box(cell.column, cell.row, cell.width, 1)};${cell.style}">${escape(cell.text)}</b>`;
    }
    const { id, row, column } = cell.picture;
    const grid = graphics.grids.get(id);
    if (!grid || !graphics.pictures.has(id)) return "";
    const size = { width: grid.columns * CELL.width, height: grid.rows * CELL.height };
    return image(id, box(cell.column, cell.row, cell.width, 1), size, { x: column * CELL.width, y: row * CELL.height });
  });
  const placed = graphics.placed
    .filter(({ id }) => graphics.pictures.has(id))
    .map(({ id, column, row, columns, rows, part }) => {
      const scale = { x: (columns * CELL.width) / part.width, y: (rows * CELL.height) / part.height };
      const natural = graphics.sizeOf(id);
      const size = { width: natural.width * scale.x, height: natural.height * scale.y };
      return image(id, box(column, row, columns, rows), size, { x: part.x * scale.x, y: part.y * scale.y });
    });
  const size = { width: terminal.cols * CELL.width, height: terminal.rows * CELL.height };
  return `<!doctype html><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; }
body { padding: 1px; font: 15px/${CELL.height}px "SF Mono", Menlo, "JetBrains Mono", Consolas, "PingFang SC", monospace; }
.window { width: ${size.width + 30}px; border: 1px solid ${line}; border-radius: ${12 * unit}px; background: ${ground}; color: ${text}; overflow: hidden; }
.bar { position: relative; height: ${bar}px; border-bottom: 1px solid ${line}; background: ${well}; color: ${muted}; font: ${13 * unit}px/${bar - 1}px system-ui, sans-serif; text-align: center; }
.bar i { position: absolute; top: ${bar / 2 - 5 * unit}px; width: ${9 * unit}px; height: ${9 * unit}px; border-radius: 50%; background: ${lineStrong}; }
.bar svg { position: absolute; top: ${(bar - 1 - mark) / 2}px; right: ${13 * unit}px; }
.screen { position: relative; width: ${size.width}px; height: ${size.height}px; margin: 12px 14px; }
.screen b, .screen i { position: absolute; white-space: pre; font-weight: 400; overflow: visible; }
</style><div class="window"><div class="bar">${[13.5, 29.5, 45.5].map((left) => `<i style="left:${left * unit}px"></i>`).join("")}${escape(title)}<svg width="${mark}" height="${mark}">${logo(theme, { x: 0, y: 0, size: mark })}</svg></div><div class="screen">${drawn.join("")}${placed.join("")}</div></div>
<script>
const probe = document.body.appendChild(Object.assign(document.createElement("span"), { textContent: "0".repeat(100) }));
document.querySelector(".screen").style.letterSpacing = ${CELL.width} - probe.getBoundingClientRect().width / 100 + "px";
probe.remove();
</script>`;
}

/** The guides show a screenshot as wide as a drawing, so its frame is enlarged to look the same beside one. */
function frameSize(columns) {
  const unit = (columns * CELL.width + 32) / PAGE.width;
  return { unit, bar: Math.round(TITLE_BAR * unit) };
}

/** The size of the window around a terminal of so many cells, in CSS pixels. */
export const windowSize = (columns, rows) => ({
  width: columns * CELL.width + 32,
  height: rows * CELL.height + frameSize(columns).bar + 28,
});
