import * as tui from "@earendil-works/pi-tui";
import { openAddress, openWithSystem } from "../files/open.ts";
import { CellSize } from "../terminal/cell-size.ts";
import type { Browsers } from "../viewer/browsers.ts";
import type { ChatLink } from "../viewer/chat-link.ts";
import type { ViewerTheme, ViewHost } from "../viewer/display.ts";
import { TerminalDisplay } from "../viewer/terminal-display.ts";
import { exec } from "./exec.ts";
import { canHide } from "./place.ts";
import type { Preferences, RunningDisplay } from "./protocol.ts";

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

export function start(
  driver: string,
  preferences: Preferences,
  chat: ChatLink,
  close: () => void,
  browsers: Browsers,
  focusChat: () => void,
  focused: boolean,
): RunningDisplay {
  const terminal = driver === "tmux" ? new Passthrough() : new PaneTerminal();
  tui.setCapabilities({ ...tui.getCapabilities(), images: "kitty", trueColor: true });
  tui.setCellDimensions(preferences.cell);
  const screen = new tui.TuiAltScreen(terminal, false, preferences.agentDir, { mouse: true });
  const cells = new CellSize(tui);
  cells.follow(screen);
  const keyboard = (here: boolean): void => {
    if (focused === here) return;
    focused = here;
    screen.requestRender();
  };
  // Not every terminal reports where the keyboard went. A key that arrives says it as well.
  terminal.heard = (data) => {
    if (data === FOCUS_OUT) keyboard(false);
    else if (data === FOCUS_IN || (tui.parseKey(data) !== undefined && !tui.isKeyRelease(data))) keyboard(true);
  };
  const ui = { theme: theme(preferences) };
  const replies = ({ bar, keys }: Preferences) => ({
    "keys.viewer": keys.viewer,
    "keys.reply": keys.reply,
    "keys.aside": keys.aside,
    "replies.bar": bar,
  });
  const settings = {
    ...replies(preferences),
    "artifacts.open": preferences.open,
    "artifacts.libraries": preferences.online,
  };
  const host: ViewHost = {
    pane: {
      canHide: canHide(driver),
      focusChat() {
        keyboard(false);
        focusChat();
      },
      get focused() {
        return focused;
      },
    },
    ctx: { ui, cwd: preferences.cwd },
    surface: {
      screen,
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
    requestRender: () => screen.requestRender(),
    openOutside: (path) => openWithSystem(exec, path),
    openAddress: (url) => openAddress(exec, url),
    async copy(text) {
      const clipboard = tui.getNativeClipboard();
      if (clipboard?.setText) await clipboard.setText(text);
      else await (await import("@earendil-works/pi-coding-agent")).copyToClipboard(text);
    },
  };
  const display = new TerminalDisplay(host, chat, () => cells.ask(), close, browsers);
  screen.setLayoutRoot(new tui.Text("Opening…", 1, 1));
  screen.start();
  process.stdin.once("end", close);
  process.stdout.once("error", close);
  return {
    display,
    update(next) {
      preferences = next;
      ui.theme = theme(next);
      Object.assign(settings, replies(next), { "artifacts.open": next.open, "artifacts.libraries": next.online });
      display.settingsChanged();
      screen.invalidate();
      screen.requestRender();
    },
    redraw: () => screen.requestRender(),
    stop() {
      cells.dispose();
      screen.stop();
    },
  };
}
