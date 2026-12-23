import { cameraGeometry } from "../../src/pictures/visual-geometry.mjs";
import { sdkFile, tui } from "./host.mjs";

const themes = await import(sdkFile("modes/interactive/theme/theme.js").href);
export const dark = themes.getThemeByName("dark"),
  light = themes.getThemeByName("light");
/** One transparent pixel. */
export const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
export const PLACEHOLDER = "\u{10eeee}";
export const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Records what Pi writes; `input` is how the user's keys and mouse arrive. */
export class Terminal {
  columns = 80;
  rows = 24;
  kittyProtocolActive = false;
  writes = [];
  start(input, resize) {
    this.input = input;
    this.resize = resize;
  }
  stop() {}
  async drainInput() {}
  write(value) {
    this.writes.push(value);
  }
  moveBy() {}
  hideCursor() {}
  showCursor() {}
  clearLine() {}
  clearFromCursor() {}
  clearScreen() {}
  setTitle() {}
  setProgress() {}
  setProgramStatus() {}
}

/** A direct Ghostty with Kitty graphics and 8×16 cells, unless told otherwise. */
export function capabilities(t, protocol = "kitty", env = {}) {
  const caps = tui.getCapabilities(),
    cells = tui.getCellDimensions();
  const names = ["TERM_PROGRAM", "TERM", "TMUX", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  Object.assign(process.env, { TERM_PROGRAM: "Ghostty", TERM: "xterm-ghostty" }, env);
  tui.setCapabilities({ images: protocol, trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 8, heightPx: 16 });
  t.after(() => {
    tui.setCapabilities(caps);
    tui.setCellDimensions(cells);
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
}

/** Changes Pi's fullscreen screen to regular mode as its settings do: a new one takes over the terminal and what is shown. */
export function regularMode(previous, directory) {
  const components = [...previous.children],
    next = new tui.TuiMainScreen(previous.terminal, false, directory);
  previous.stop({ preserveScreen: true });
  previous.setFocus(null);
  previous.clear();
  previous.setLayoutRoot(undefined);
  for (const component of components) next.addChild(component);
  next.start();
  return next;
}

export function thumbnail(width = 4, height = 4) {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([80, 140, 220, 255], i);
  return { widthPx: width, heightPx: height, columns: width, rows: Math.ceil(height / 2), pixels };
}

/** A synthetic drawing of a request: it exercises routing, not the drawing itself. */
export function frame(request, naturalWidth = 1600, naturalHeight = 1000) {
  return {
    data: PNG,
    widthPx: request.widthPx,
    heightPx: request.heightPx,
    view: cameraGeometry(
      naturalWidth,
      naturalHeight,
      request.widthPx,
      request.heightPx,
      request.zoom,
      request.centerX,
      request.centerY,
    ),
    thumbnail: thumbnail(),
  };
}

export const uploads = (writes) =>
  [...writes.join("").matchAll(/\x1b_Ga=T,[^\x1b]*?i=(\d+),/g)].map((match) => Number(match[1]));
export const deletions = (writes) =>
  [...writes.join("").matchAll(/\x1b_Ga=d,d=I,i=(\d+),/g)].map((match) => Number(match[1]));

export function mouse(overrides = {}) {
  return {
    type: "wheel",
    button: "none",
    x: 30,
    y: 10,
    screenX: 30,
    screenY: 10,
    width: 80,
    height: 24,
    shift: false,
    ctrl: false,
    alt: false,
    wheelDelta: 1,
    ...overrides,
  };
}
