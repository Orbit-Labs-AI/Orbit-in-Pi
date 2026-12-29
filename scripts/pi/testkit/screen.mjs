import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { Container, getKeybindings, HStack, Text, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { host } from "../host.mjs";
import { plainTheme } from "./extension-api.mjs";

const { createChatViewport } = await import(
  new URL("modes/interactive/chat-viewport.js", pathToFileURL(host().sdkEntry)).href
);

/** As tmux sends them. */
const KEYS = {
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[1~",
  end: "\x1b[4~",
  pageUp: "\x1b[5~",
  pageDown: "\x1b[6~",
  tab: "\t",
  "shift+tab": "\x1b[Z",
  enter: "\r",
  escape: "\x1b",
  backspace: "\x7f",
  space: " ",
};

/** A terminal that is only a size: what is written is dropped, and `input` is how keys and the mouse arrive. */
class SizedTerminal {
  kittyProtocolActive = false;
  constructor(columns, rows) {
    Object.assign(this, { columns, rows });
  }
  start(input, resize) {
    Object.assign(this, { input, resize });
  }
  async drainInput() {}
}
const WRITING =
  "stop write moveBy hideCursor showCursor clearLine clearFromCursor clearScreen setTitle setProgress setProgramStatus";
for (const name of WRITING.split(" ")) SizedTerminal.prototype[name] = () => undefined;

/**
 * Pi's own fullscreen screen at any size, with `ui.custom` as Pi runs it: for views, their keys, clicks and taps. It
 * shows a chat, an input field of three rows, what a test adds to `belowInput`, and a footer; with `beside`, a side pane
 * of its width and lines.
 */
export class Screen {
  #terminal;
  #tui;
  #isAsked = false;
  #removeOverlay = () => undefined;
  belowInput = new Container();

  constructor(t, { columns = 80, rows = 24, theme = plainTheme, chat = "chat", beside } = {}) {
    this.#terminal = new SizedTerminal(columns, rows);
    this.#tui = new TuiAltScreen(this.#terminal, false);
    const input = Object.assign(new Text("─\ninput\n─", 0, 0), { handleInput() {} });
    const containers = Object.fromEntries(
      ["pendingMessages", "status", "widgetsAbove", "editor", "footer"].map((name) => [name, new Container()]),
    );
    containers.editor.addChild(input);
    containers.footer.addChild(new Text("footer", 0, 0));
    const document = new Text(chat, 0, 0);
    const { root } = createChatViewport({ document, ...containers, widgetsBelow: this.belowInput });
    const pane = beside && { render: () => beside.lines, invalidate() {} };
    this.#tui.setLayoutRoot(
      pane
        ? new HStack([
            { component: root, grow: 1, basis: 0 },
            { component: pane, basis: beside.width },
          ])
        : root,
    );
    this.#tui.setFocus(input);
    this.#tui.start();
    const requestRender = this.#tui.requestRender.bind(this.#tui);
    this.#tui.requestRender = (force) => {
      this.#isAsked = true;
      requestRender(force);
    };
    this.ui = { theme, custom: (factory, options) => this.#custom(factory, options, theme) };
    t.after(() => this.#tui.stop());
  }

  /** As Pi's showExtensionCustom does it, also what it leaves out: a view that is done before it is shown isn't disposed. */
  async #custom(factory, { overlay, overlayOptions, onHandle } = {}, theme) {
    assert.ok(overlay, "Screen shows overlays only");
    const { promise, resolve } = Promise.withResolvers();
    let isDone = false;
    const done = (result) => {
      if (isDone) return;
      isDone = true;
      this.#removeOverlay();
      resolve(result);
    };
    const component = await factory(this.#tui, theme, getKeybindings(), done);
    if (isDone) return promise;
    const options = typeof overlayOptions === "function" ? overlayOptions() : overlayOptions;
    const handle = this.#tui.showOverlay(component, options);
    const below = this.#removeOverlay;
    this.#removeOverlay = () => {
      this.#removeOverlay = below;
      handle.hide();
      component.dispose?.();
    };
    onHandle?.(handle);
    return promise;
  }

  /** What `/new` and `/resume` do to the views of extensions: they go, and nobody is told. */
  replaceSession() {
    this.#removeOverlay();
  }

  /** The rows as the user sees them now. */
  get rows() {
    this.#tui.renderNow();
    return this.#shown;
  }

  get #shown() {
    return this.#tui.getScreenLines().map((line) => stripVTControlCharacters(line).trimEnd());
  }

  get ansi() {
    this.#tui.renderNow();
    return this.#tui.getScreenLines();
  }

  /** The rows once every frame that was asked for is drawn. */
  async settled() {
    for (let frame = 0; frame < 10; frame++) {
      this.#isAsked = false;
      this.#tui.renderNow();
      await new Promise(setImmediate);
      if (!this.#isAsked) return this.#shown;
    }
    assert.fail("The screen asks for frame after frame");
  }

  get text() {
    return this.rows.join("\n");
  }

  /** Keys by their names, or a character. */
  press(...keys) {
    for (const key of keys) this.type(KEYS[key] ?? key);
  }

  type(data) {
    this.#terminal.input(data);
  }

  /** A finger or a mouse button that goes down and up on one cell. */
  click(column, row) {
    for (const end of ["M", "m"]) this.type(`\x1b[<0;${column + 1};${row + 1}${end}`);
  }

  /** Clicks the first place that shows a text. */
  clickOn(text) {
    const { rows } = this;
    const row = rows.findIndex((line) => line.includes(text));
    assert.ok(row >= 0, `${text} is on the screen\n${rows.join("\n")}`);
    this.click(visibleWidth(rows[row].slice(0, rows[row].indexOf(text))), row);
  }

  wheel(direction, column = 2, row = 2) {
    this.type(`\x1b[<${direction < 0 ? 64 : 65};${column + 1};${row + 1}M`);
  }

  resize(columns, rows) {
    Object.assign(this.#terminal, { columns, rows });
    this.#terminal.resize();
  }
}
