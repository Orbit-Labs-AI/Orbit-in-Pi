import { constants, openSync } from "node:fs";
import { ReadStream, WriteStream } from "node:tty";
import * as tui from "@earendil-works/pi-tui";
import { openAddress, openWithSystem } from "../files/open.ts";
import { CellSize } from "../terminal/cell-size.ts";
import { drawnInDock } from "../terminal/kitty-frames.ts";
import type { Browsers } from "../viewer/browsers.ts";
import type { ChatLink } from "../viewer/chat-link.ts";
import type { ViewerTheme, ViewHost, Layout, Frame } from "../viewer/display.ts";
import { TerminalDisplay } from "../viewer/terminal-display.ts";
import { Drawing } from "./drawing.ts";
import { exec } from "./exec.ts";
import type { Dimensions, Loan, Preferences, RunningDisplay, Screen, ToChat } from "./protocol.ts";

const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";

/** Pi's screen keeps the reports on the keyboard for itself, so they are heard on their way there. */
class PaneTerminal extends tui.ProcessTerminal {
  heard: (data: string) => void = () => undefined;

  override start(input: (data: string) => void, resize: () => void): void {
    super.start((data) => {
      this.heard(data);
      input(data);
    }, resize);
  }
}

class Passthrough extends PaneTerminal {
  override write(value: string): void {
    const wrapped = value.replace(
      /\x1b_G[^\x1b]*\x1b\\/g,
      (apc) => "\x1bPtmux;" + apc.replaceAll("\x1b", "\x1b\x1b") + "\x1b\\",
    );
    super.write(wrapped);
  }
}

function theme({ appearance, colors }: Preferences): ViewerTheme {
  const ansi = new Map<string, string>(Object.entries(colors));
  return {
    appearance,
    fg: (role, text) => (ansi.get(role) ?? "") + text + "\x1b[22;39m",
    bg: (role, text) => (ansi.get(role) ?? "") + text + "\x1b[49m",
    bold: (text) => "\x1b[1m" + text + "\x1b[22m",
    inverse: (text) => "\x1b[7m" + text + "\x1b[27m",
  };
}

/** ProcessTerminal uses the process streams at every call, including stop(). */
function borrow(loan: Loan, close: () => void) {
  const open = () => openSync(loan.tty, constants.O_RDWR | constants.O_NOCTTY);
  const { stdin, stdout } = process;
  const input = new ReadStream(open());
  const output = new WriteStream(open());
  input.once("end", close);
  input.on("error", close);
  output.on("error", close);
  const resize = ({ columns, rows }: Dimensions) => {
    // Node caches the size of a borrowed tty. SIGWINCH goes to the pane, not this process.
    Object.assign(output, { columns, rows });
    output.emit("resize");
  };
  resize(loan);
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  Object.defineProperty(process, "stdout", { configurable: true, value: output });
  return {
    resize,
    dispose() {
      Object.defineProperty(process, "stdin", { configurable: true, value: stdin });
      Object.defineProperty(process, "stdout", { configurable: true, value: stdout });
      input.off("end", close);
      input.destroy();
      output.destroy();
    },
  };
}

function pane(loan: Loan, agentDir: string, tmux: boolean, close: () => void, keyboard: (here: boolean) => void) {
  const streams = borrow(loan, close);
  const terminal = tmux ? new Passthrough() : new PaneTerminal();
  const screen = new tui.TuiAltScreen(terminal, false, agentDir, { mouse: true });
  const cells = new CellSize(tui);
  cells.follow(screen);
  terminal.heard = (data) => {
    if (data === FOCUS_OUT) keyboard(false);
    else if (data === FOCUS_IN || (tui.parseKey(data) !== undefined && !tui.isKeyRelease(data))) keyboard(true);
  };
  screen.setLayoutRoot(new tui.Text("Opening…", 1, 1));
  screen.start();
  return {
    screen,
    measure: () => cells.ask(),
    resize: streams.resize,
    dispose() {
      cells.dispose();
      screen.stop();
      streams.dispose();
    },
  };
}

export function start(
  driver: string,
  preferences: Preferences,
  chat: ChatLink,
  close: () => void,
  browsers: Browsers,
  tell: (message: ToChat) => void,
  first: Screen | undefined,
  hangUp: () => void,
): RunningDisplay {
  if (!first) throw new Error("Missing viewer screen.");
  tui.setCapabilities({ ...tui.getCapabilities(), images: "kitty", trueColor: true });
  let current = first;
  let frame: Frame | undefined;
  let borrowed: ReturnType<typeof pane> | undefined;
  let dock: Drawing | undefined;
  const screen = () => borrowed?.screen ?? dock;
  const render = () => screen()?.requestRender();
  const keyboard = (here: boolean): void => {
    if (current.focused === here) return;
    current.focused = here;
    if (borrowed) tell({ type: "keyboard", focused: here });
    else if (frame) frame.focused = here;
    render();
  };
  const stop = () => {
    borrowed?.dispose();
    borrowed = undefined;
    dock?.dispose();
    dock = undefined;
  };
  const attach = (next: Screen) => {
    stop();
    current = next;
    tui.setCellDimensions(preferences.cell);
    if (next.type === "dock") dock = new Drawing(next, tell);
    else borrowed = pane(next, preferences.agentDir, driver === "tmux", hangUp, keyboard);
  };
  attach(first);
  const ui = { theme: theme(preferences) };
  const settingsFor = ({ bar, keys, open, online }: Preferences) => ({
    "keys.viewer": keys.viewer,
    "keys.place": keys.place,
    "keys.select": keys.select,
    "keys.reply": keys.reply,
    "keys.aside": keys.aside,
    "replies.bar": bar,
    "artifacts.open": open,
    "artifacts.libraries": online,
  });
  let settings = settingsFor(preferences);
  const paneFocus = {
    get focused() {
      return current.focused;
    },
  };
  const host: ViewHost = {
    get pane() {
      return current.type === "terminal" ? paneFocus : undefined;
    },
    ctx: { ui, cwd: preferences.cwd },
    surface: {
      get screen() {
        return screen();
      },
      protocol: "kitty",
      showImages: true,
      placeholders: true,
      showsPages: true,
      fullscreen: driver !== "tmux",
    },
    agentDir: preferences.agentDir,
    enabled: true,
    get browser() {
      return preferences.browser || undefined;
    },
    settings: { get: <K extends keyof typeof settings>(key: K): (typeof settings)[K] => settings[key] },
    requestRender: render,
    openOutside: (path) => openWithSystem(exec, path),
    openAddress: (url) => openAddress(exec, url),
  };
  const layout: Layout = {
    get mounted() {
      return !!frame;
    },
    get placement() {
      return current.type === "dock" ? current.placement : "full";
    },
    dialogOpen: false,
    canDock: () => current.type === "dock" && current.canDock,
    width: (columns) => columns + 1,
    mount(next) {
      frame = next;
      if (borrowed) {
        borrowed.screen.setLayoutRoot(next);
        borrowed.screen.setFocus(next);
      } else {
        next.focused = current.focused;
        dock?.mount(next);
      }
    },
    unmount() {
      borrowed?.screen.setFocus(null);
      frame = undefined;
    },
    toggle: () => tell({ type: "full" }),
    focus: () => tell({ type: "focusViewer" }),
    leave: () => {
      keyboard(false);
      tell({ type: "focusChat" });
    },
  };
  const display = new TerminalDisplay(host, chat, () => borrowed?.measure(), layout, close, browsers);
  const exit = async (key: string): Promise<void> => {
    const taken = !!(await frame?.takesText?.());
    tell({ type: "exit", taken });
    if (taken) dock?.input(key);
  };
  return {
    display,
    control(message) {
      switch (message.type) {
        case "screen":
          attach(message.screen);
          display.moved();
          dock?.draw();
          borrowed?.screen.renderNow();
          break;
        case "resize":
          (borrowed ?? dock)?.resize(message);
          break;
        case "focus":
          keyboard(message.focused);
          break;
        case "input":
          if (message.exit) return exit(message.data);
          dock?.input(message.data);
          break;
        case "mouse":
          dock?.mouse(message.event);
          break;
        case "cleared":
          if (dock) drawnInDock(dock.terminal);
          break;
      }
    },
    update(next) {
      preferences = next;
      ui.theme = theme(next);
      if (dock) tui.setCellDimensions(next.cell);
      settings = settingsFor(next);
      display.settingsChanged();
      frame?.invalidate();
      render();
    },
    redraw: render,
    stop,
  };
}
