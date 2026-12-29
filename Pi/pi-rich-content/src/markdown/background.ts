import { patchMethods } from "../host/patch.ts";
type Tui = Pick<typeof import("@earendil-works/pi-tui"), "visibleWidth" | "truncateToWidth">;
type Background = (text: string) => string;
interface Surface {
  sample: string;
  code?: string;
  rgb?: [number, number, number];
}

// Keep OSC/DCS/APC payloads opaque, including OSC 8 links. Only actual SGRs
// participate in background composition; RGB zero/49 operands are not resets.
const SGRS = /\x1b\[[\d;:]*m/g;
const SGR = /^\x1b\[([\d;:]*)m$/;
const SENTINEL = "\0pi-rich-background\0";
const RESET = "\x1b[49m";
// Only an empty parameter, zero or 49 can end the color. Let the SGR parser distinguish them from color operands.
const MAY_RESET = /\x1b\[(?:[\d:]*;)*0*(?:49)?[:;m]/;
const imageLine = (line: string) => /\x1b_G|\x1b\]1337;File=/.test(line);

/** 38/48/58;5;n and 38/48/58;2;[space;]r;g;b with semicolons consume their operands; only a complete 48 sets the background. */
function extendedColor(parameters: string[], index: number, code: number): { change?: string; skip: number } {
  const mode = Number(parameters[index + 1]);
  let count = 0;
  if (mode === 5) count = 2;
  else if (mode === 2) count = parameters[index + 2] === "" ? 5 : 4;
  if (!count || index + count >= parameters.length) return { skip: 0 };
  return {
    change: code === 48 ? `\x1b[${parameters.slice(index, index + count + 1).join(";")}m` : undefined,
    skip: count,
  };
}

function sgrStep(parameters: string[], index: number): { change?: string | null; skip: number } {
  const pieces = parameters[index]!.split(":");
  const code = Number(pieces[0]);
  if (code === 0 || code === 49) return { change: null, skip: 0 };
  if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) return { change: `\x1b[${code}m`, skip: 0 };
  if (code !== 38 && code !== 48 && code !== 58) return { skip: 0 };
  // Colon forms carry their operands in the same parameter.
  if (pieces.length > 1)
    return {
      change: code === 48 && (pieces[1] === "2" || pieces[1] === "5") ? `\x1b[${parameters[index]}m` : undefined,
      skip: 0,
    };
  return extendedColor(parameters, index, code);
}

/** undefined: untouched; null: reset; string: explicit background set. */
function backgroundChange(sequence: string): string | null | undefined {
  const match = SGR.exec(sequence);
  if (!match) return undefined;
  const parameters = match[1]!.split(";");
  let change: string | null | undefined;
  for (let i = 0; i < parameters.length; i++) {
    const step = sgrStep(parameters, i);
    if (step.change !== undefined) change = step.change;
    i += step.skip;
  }
  return change;
}

function rgb(code?: string): Surface["rgb"] {
  if (!code) return undefined;
  const match = /^\x1b\[48;2;(\d+);(\d+);(\d+)m$/.exec(code) ?? /^\x1b\[48:2:(?:\d*:)?(\d+):(\d+):(\d+)m$/.exec(code);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
  const indexed = /^\x1b\[48[;:]5[;:](\d+)m$/.exec(code);
  const index = indexed ? Number(indexed[1]) : -1;
  // The terminal may redefine colors 0–15, so never guess their RGB.
  if (index >= 232 && index <= 255) return [8 + (index - 232) * 10, 8 + (index - 232) * 10, 8 + (index - 232) * 10];
  if (index >= 16 && index < 232) {
    const value = index - 16,
      levels = [0, 95, 135, 175, 215, 255];
    return [levels[Math.floor(value / 36)]!, levels[Math.floor(value / 6) % 6]!, levels[value % 6]!];
  }
  return undefined;
}

export function sampleBackground(background?: Background): Surface | undefined {
  if (!background) return undefined;
  const sample = background(SENTINEL);
  const index = sample.indexOf(SENTINEL);
  if (index < 0 || sample.includes(SENTINEL, index + SENTINEL.length)) return { sample };
  const prefix = sample.slice(0, index);
  const suffix = sample.slice(index + SENTINEL.length);
  // Only pure SGR wrappers are paint scopes; other callbacks may move the cursor.
  if (prefix.replace(SGRS, "") || suffix.replace(SGRS, "")) return { sample };
  let code: string | null | undefined;
  for (const sequence of prefix.match(SGRS) ?? []) {
    const change = backgroundChange(sequence);
    if (change !== undefined) code = change;
  }
  return { sample, code: code ?? undefined, rgb: rgb(code ?? undefined) };
}

function controlStringEnd(text: string, start: number, kind: string): number {
  for (let i = start; i < text.length; i++) {
    if (kind === "]" && text[i] === "\x07") return i + 1;
    if (text[i] === "\x1b" && text[i + 1] === "\\") return i + 2;
  }
  return text.length;
}

function csiEnd(text: string, start: number): { end: number; complete: boolean } {
  let i = start;
  while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x3f) i++;
  if (i < text.length && text.charCodeAt(i) >= 0x40 && text.charCodeAt(i) <= 0x7e)
    return { end: i + 1, complete: true };
  return { end: i, complete: false };
}

export function restoreBackground(text: string, code: string): string {
  const chunks: string[] = [];
  let copied = 0;
  // Scan once even when an unterminated control string contains many escapes.
  for (let i = 0; i < text.length;) {
    const escape = text.indexOf("\x1b", i);
    if (escape < 0) break;
    const kind = text[escape + 1];
    if (kind && "]PX^_".includes(kind)) i = controlStringEnd(text, escape + 2, kind);
    else if (kind === "[") {
      const csi = csiEnd(text, escape + 2);
      i = csi.end;
      if (csi.complete && backgroundChange(text.slice(escape, i)) === null) {
        chunks.push(text.slice(copied, i), code);
        copied = i;
      }
    } else i = escape + 1;
  }
  return chunks.length ? chunks.join("") + text.slice(copied) : text;
}

export function paintBackground(
  tui: Tui,
  line: string,
  width: number,
  background: Background,
  surface = sampleBackground(background),
): string {
  if (imageLine(line)) return line;
  const columns = tui.visibleWidth(line);
  const code = surface?.code;
  // Pi pads but does not clip. A row that fits only needs repair if its background ended early.
  if (columns === width && code && line.startsWith(code) && line.endsWith(RESET)) {
    const inside = line.slice(code.length, -RESET.length);
    if (!MAY_RESET.test(inside)) return line;
    const fixed = restoreBackground(inside, code);
    return fixed === inside ? line : code + fixed + RESET;
  }
  const clipped = columns > width ? tui.truncateToWidth(line, Math.max(0, width), "") : line;
  const used = clipped === line ? columns : tui.visibleWidth(clipped);
  const padded = clipped + " ".repeat(Math.max(0, width - used));
  return background(code ? restoreBackground(padded, code) : padded);
}

export function paintRows(
  tui: Tui,
  lines: readonly string[],
  width: number,
  background?: Background,
  surface = sampleBackground(background),
): readonly string[] {
  if (!background || !surface?.code || !lines.length) return lines;
  const reservations = lines.includes("") && lines.some(imageLine);
  let painted: string[] | undefined;
  for (const [index, line] of lines.entries()) {
    if (reservations && !line) continue;
    const row = paintBackground(tui, line, width, background, surface);
    if (row !== line) (painted ??= lines.slice())[index] = row;
  }
  return painted ?? lines;
}

interface Painted {
  background: Background | undefined;
  surface: Surface | undefined;
  native?: readonly string[];
  rows: readonly string[];
}

interface PaintedBox {
  bgFn?: Background;
  cache?: object;
  render(width: number): readonly string[];
}
interface PaintedText {
  customBgFn?: Background;
  cachedLines?: readonly string[];
  render(width: number): readonly string[];
}

export function installSurfaces(tui: typeof import("@earendil-works/pi-tui"), enabled: () => boolean) {
  const boxes = tui.Box.prototype as unknown as PaintedBox;
  const texts = tui.Text.prototype as unknown as PaintedText;
  const painted = new WeakMap<WeakKey, Painted>();
  let current: Surface | undefined;
  let depth = 0;
  let disposed = false;

  function recordOf(component: WeakKey, background: Background | undefined, kept: boolean): Painted {
    const known = painted.get(component);
    if (known && kept && known.background === background) return known;
    const created: Painted = { background, surface: sampleBackground(background), rows: [] };
    painted.set(component, created);
    return created;
  }
  function rowsOf(record: Painted, native: readonly string[], width: number): readonly string[] {
    if (record.native !== native) {
      record.native = native;
      record.rows = paintRows(tui, native, width, record.background, record.surface);
    }
    return record.rows;
  }

  const boxPatch = patchMethods(boxes, { owner: "box" }, (native) => ({
    render(width) {
      if (disposed || !enabled()) return native.render.call(this, width);
      const record = recordOf(this, this.bgFn, this.cache !== undefined);
      const previous = current;
      if (record.surface?.code) current = record.surface;
      depth++;
      try {
        const lines = native.render.call(this, width);
        // Pi already pads native image reservations. Changing those rows breaks cropping.
        return record.native !== lines && lines.some(imageLine) ? lines : rowsOf(record, lines, width);
      } finally {
        depth--;
        current = previous;
      }
    },
  }));
  if (!boxPatch) return;
  const textPatch = patchMethods(texts, { owner: "text" }, (native) => ({
    render(width) {
      if (!this.customBgFn || disposed || !enabled()) return native.render.call(this, width);
      const record = recordOf(this, this.customBgFn, this.cachedLines !== undefined);
      return rowsOf(record, native.render.call(this, width), width);
    },
  }));
  if (!textPatch) {
    boxPatch.undo();
    return;
  }
  return {
    get current() {
      return current;
    },
    get nested() {
      return depth > 0;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      textPatch.undo();
      boxPatch.undo();
    },
  };
}
