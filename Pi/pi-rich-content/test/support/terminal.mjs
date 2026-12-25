import xterm from "@xterm/headless";
import { placeholderRows } from "../../src/terminal/kitty-wire.ts";

export function terminal(columns, rows = 30) {
  return new xterm.Terminal({
    cols: Math.max(1, columns),
    rows: Math.max(1, rows),
    allowProposedApi: true,
    scrollback: 0,
    logLevel: "off",
  });
}
export const writeTerminal = (term, ansi) => new Promise((resolve) => term.write(ansi, resolve));

const GRAPHICS =
  /\x1b_G([^;\x1b]*)[^\x1b]*\x1b\\|(\x1b\[2J|\x1b\[\?1049[hl])|38;2;(\d+);(\d+);(\d+)[\d;]*m(?:\x1b\[(?![\d;]*38;)[\d;]*m|\x1b\]8;[^\x1b]*\x1b\\)*\u{10EEEE}\p{M}{2}(\p{M})/gu;
// Learn the wire alphabet, but track uploads, erases and visible cells independently.
const highBytes = new Map(
  Array.from({ length: 256 }, (_, n) => [Array.from(placeholderRows(n * 0x1000000 + 1, 1, 1)[0].split("m")[1])[3], n]),
);
export class TerminalImages {
  held = new Set();
  peak = 0;
  /** Images whose cells were drawn while the terminal did not hold them, other than in a frame that clears it first. */
  blank = new Set();

  write(text) {
    let cleared = false;
    for (const [, graphics, clear, red, green, blue, high] of text.matchAll(GRAPHICS)) {
      const id = Number(/(?:^|,)i=(\d+)/.exec(graphics ?? "")?.[1]);
      if (clear || /^a=d,d=A/.test(graphics)) {
        this.held.clear();
        cleared = true;
      } else if (/^a=T/.test(graphics)) this.held.add(id);
      else if (/^a=d/.test(graphics)) this.held.delete(id);
      else if (graphics === undefined && !cleared && !this.held.has(colorId(red, green, blue, high)))
        this.blank.add(colorId(red, green, blue, high));
    }
    this.peak = Math.max(this.peak, this.held.size);
  }

  /** The images whose cells are in these rows and which the terminal does not hold. */
  missing(rows) {
    const shown = [...rows.join("\n").matchAll(GRAPHICS)]
      .filter((match) => match[3])
      .map((match) => colorId(match[3], match[4], match[5], match[6]));
    return { shown: new Set(shown).size, missing: new Set(shown.filter((id) => !this.held.has(id))).size };
  }
}
const colorId = (red, green, blue, high) =>
  highBytes.get(high) * 0x1000000 + ((Number(red) << 16) | (Number(green) << 8) | Number(blue));

/** Consume actual ANSI, rather than inferring colors from strings or widths. */
export async function renderedCells(lines, columns) {
  const term = terminal(columns, lines.length + 1);
  try {
    await writeTerminal(term, "\x1b[?7l" + lines.map((line) => line + "\x1b[0m").join("\r\n"));
    return lines.map((_, y) =>
      Array.from({ length: columns }, (_, x) => {
        const cell = term.buffer.active.getLine(y).getCell(x);
        return {
          text: cell.getChars(),
          width: cell.getWidth(),
          bg: cell.getBgColor(),
          bgDefault: cell.isBgDefault(),
          bgRGB: cell.isBgRGB(),
          fg: cell.getFgColor(),
          fgDefault: cell.isFgDefault(),
          fgRGB: cell.isFgRGB(),
          bold: Boolean(cell.isBold()),
          italic: Boolean(cell.isItalic()),
          underline: Boolean(cell.isUnderline()),
          strikethrough: Boolean(cell.isStrikethrough()),
        };
      }),
    );
  } finally {
    term.dispose();
  }
}
