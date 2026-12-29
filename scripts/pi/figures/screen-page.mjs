import { banner, BAR } from "./components.mjs";
import { pictureCell } from "./graphics.mjs";
import { PAGE } from "./grid.mjs";
import { logo } from "./logo.mjs";
import { lift } from "./primitives.mjs";
import { palette } from "./theme.mjs";

/** The size of a cell in CSS pixels. */
export const CELL = { width: 9, height: 18 };
/** In parts of a drawing's width, like all sizes around a terminal: the title bar, higher than in a drawing for the logo. */
const TITLE_BAR = BAR + 10;
const LOGO = 36;
/** Between two terminals. */
const GAP = 20;
/** A terminal with fewer columns is a phone: rounder, and without the buttons of a window. */
const PHONE = 60;
/** A notification hangs over the title bar, left of the logo. */
const NOTICE = { width: 250, x: PAGE.width - 63 - 250, y: 2, above: 46 };
/** Blank CSS pixels around the cells. */
const PAD = { x: 14, y: 12 };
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

/** The arms of a line from the middle of its cell, and how much of a cell a block fills from below or, as a shade, in depth. */
const LINES = Object.fromEntries(
  "─lr │ud ┌rd ┐ld └ru ┘lu ├rud ┤lud ┬lrd ┴lru ┼lrud ╭rd ╮ld ╰ru ╯lu".split(" ").map(([sign, ...arms]) => [sign, arms]),
);
const FILLS = "▁▂▃▄▅▆▇█";
const SHADES = "░▒▓";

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
    ground && `background-color:${ground}`,
    cell.isBold() && "font-weight:700",
    cell.isItalic() && "font-style:italic",
    cell.isDim() && "opacity:.62",
    cell.isUnderline() && "text-decoration:underline;text-underline-offset:3px",
    cell.isStrikethrough() && "text-decoration:line-through",
  ]
    .filter(Boolean)
    .join(";");
}

/** Terminals draw lines and blocks themselves, from edge to edge; the letters of a font would leave gaps between rows. */
function drawing(sign) {
  const { height, width } = CELL;
  const [x, y] = [(width - 1) / 2, height / 2];
  const area = (left, top, wide, high, color = "currentColor") =>
    `linear-gradient(${color} 0 0) ${left}px ${top}px/${wide}px ${high}px no-repeat`;
  const arms = { l: [0, y, x + 1, 1], r: [x, y, width - x, 1], u: [x, 0, 1, y + 1], d: [x, y, 1, height - y] };
  if (LINES[sign]) return LINES[sign].map((arm) => area(...arms[arm])).join();
  const eighths = FILLS.indexOf(sign) + 1;
  if (eighths) return area(0, height * (1 - eighths / 8), width, (height * eighths) / 8);
  const quarters = SHADES.indexOf(sign) + 1;
  return quarters
    ? area(0, 0, width, height, `color-mix(in srgb, currentColor ${quarters * 25}%, transparent)`)
    : undefined;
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

/** What a terminal shows, pictures included. */
function screenOf({ graphics, terminal }, theme) {
  const box = (left, top, columns, rows) =>
    `left:${left * CELL.width}px;top:${top * CELL.height}px;width:${columns * CELL.width}px;height:${rows * CELL.height}px`;
  const image = (id, place, size, offset) =>
    `<i style="${place};background:url(data:image/png;base64,${graphics.pictures.get(id).toString("base64")}) ${-offset.x}px ${-offset.y}px/${size.width}px ${size.height}px no-repeat"></i>`;
  const drawn = joined([...cellsOf(terminal, graphics, theme)]).map((cell) => {
    if (!cell.picture) {
      if (!cell.text.trim() && !cell.style.includes("background")) return "";
      const place = box(cell.column, cell.row, cell.width, 1);
      const drawn = drawing(cell.text);
      if (!drawn)
        return `<b${cell.width === 2 && !/^[\x20-\x7e]/.test(cell.text) ? ' class="wide"' : ""} style="${place};${cell.style}">${escape(cell.text)}</b>`;
      return `<b style="${place};background:${drawn};${cell.style}"></b>`;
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
  const size = `width:${terminal.cols * CELL.width}px;height:${terminal.rows * CELL.height}px`;
  return `<div class="screen" style="${size}">${drawn.join("")}${placed.join("")}</div>`;
}

/**
 * The guides show a screenshot as wide as a drawing, so what stands around the terminals is enlarged to look the same
 * beside one: `unit` CSS pixels are one pixel of a drawing. The page has a clear edge of one pixel.
 */
function frameOf(screens, notice) {
  const windows = screens.reduce((sum, { terminal }) => sum + terminal.cols * CELL.width + 2 * PAD.x + 2, 0);
  const unit = (windows + 2) / (PAGE.width - GAP * (screens.length - 1));
  const rows = Math.max(...screens.map(({ terminal }) => terminal.rows));
  const [bar, top] = [Math.round(TITLE_BAR * unit), notice ? Math.round(NOTICE.above * unit) : 0];
  return {
    unit,
    bar,
    top,
    width: Math.ceil(PAGE.width * unit),
    height: top + bar + rows * CELL.height + 2 * PAD.y + 4,
  };
}

/** The windows of one or several terminals side by side, and the notification macOS shows above them. */
export function screenPage({ notice, screens, theme }) {
  const { ground, text } = THEMES[theme];
  const { line, lineStrong, muted, well } = palette(undefined, theme);
  const { bar, height, top, unit, width } = frameOf(screens, notice);
  const mark = LOGO * unit;
  const signed = `<svg class="mark" width="${mark}" height="${mark}">${logo(theme, { x: 0, y: 0, size: mark })}</svg>`;
  const buttons = [13.5, 29.5, 45.5].map((left) => `<i style="left:${left * unit}px"></i>`).join("");
  const windows = screens.map(({ title, ...screen }, index) => {
    const isPhone = screen.terminal.cols < PHONE;
    const above = `${isPhone ? "" : buttons}${escape(title)}${index === screens.length - 1 ? signed : ""}`;
    return `<div class="window${isPhone ? " phone" : ""}"><div class="bar">${above}</div>${screenOf(screen, theme)}</div>`;
  });
  const pal = { ...palette("pi-notify", theme), figure: "notice" };
  const shown = notice
    ? `<svg class="notice" width="${width}" height="${height}" viewBox="0 0 ${PAGE.width} ${height / unit}">${lift(pal)}${banner(
        pal,
        "en",
        { ...NOTICE, ...notice, color: pal.accent },
      )
        .flat(Infinity)
        .join("")}</svg>`
    : "";
  const html = `<!doctype html><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; }
body { display: flex; justify-content: space-between; align-items: start; width: ${width}px; padding: ${top + 1}px 1px 1px; font: 15px/${CELL.height}px "SF Mono", Menlo, "JetBrains Mono", Consolas, "PingFang SC", monospace; }
.window { border: 1px solid ${line}; border-radius: ${12 * unit}px; background: ${ground}; color: ${text}; overflow: hidden; }
.phone { border-radius: ${24 * unit}px; }
.bar { position: relative; height: ${bar}px; border-bottom: 1px solid ${line}; background: ${well}; color: ${muted}; font: ${13 * unit}px/${bar - 1}px system-ui, sans-serif; text-align: center; }
.bar i { position: absolute; top: ${bar / 2 - 5 * unit}px; width: ${9 * unit}px; height: ${9 * unit}px; border-radius: 50%; background: ${lineStrong}; }
.mark { position: absolute; top: ${(bar - 1 - mark) / 2}px; right: ${13 * unit}px; }
.notice { position: absolute; top: 0; left: 0; font-family: system-ui, sans-serif; }
.screen { position: relative; margin: ${PAD.y}px ${PAD.x}px; }
.screen b, .screen i { position: absolute; white-space: pre; font-weight: 400; overflow: visible; }
.screen .wide { font-size: 17px; letter-spacing: 0; text-align: center; }
</style>${windows.join("")}${shown}
<script>
const probe = document.body.appendChild(Object.assign(document.createElement("span"), { textContent: "0".repeat(100) }));
for (const screen of document.querySelectorAll(".screen")) screen.style.letterSpacing = ${CELL.width} - probe.getBoundingClientRect().width / 100 + "px";
probe.remove();
</script>`;
  return { html, size: { width, height } };
}
