import { tmpdir } from "node:os";
import { stripVTControlCharacters as strip } from "node:util";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { Panel } from "../../src/pane/dock.ts";
import { Viewer } from "../../src/viewer/viewer.ts";
import { tui } from "../support/host.mjs";
import { sessionScope } from "../support/scope.mjs";
import { capabilities, dark, Terminal } from "../support/viewer.mjs";

export const items = ["one", "two", "three"].map((name) => ({
  kind: "picture",
  key: name,
  title: `Picture ${name}`,
  data: name,
  mimeType: "image/png",
}));
export const page = { kind: "page", key: "page", title: "Board", path: "/board.html", pictures: [] };
export const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** Pi's fullscreen TUI with a chat, an input field and the viewer over a stage that records what reaches it. */
export function viewerFixture(t, { columns = 160, rows = 40, mode = "fullscreen", chat = [] } = {}) {
  capabilities(t);
  const terminal = Object.assign(new Terminal(), { columns, rows });
  const copied = [];
  const screen =
    mode === "fullscreen"
      ? new tui.TuiAltScreen(terminal, false, tmpdir(), {
          copySelection: async (text) => {
            copied.push(text);
            return true;
          },
        })
      : new tui.TuiMainScreen(terminal, false, tmpdir());
  const document = new tui.Container();
  for (const child of chat.length ? chat : [new tui.Text(`chat ${LETTERS.repeat(6)}`, 0, 0)]) document.addChild(child);
  const editor = {
    focused: false,
    typed: "",
    getText: () => "",
    render: () => ["> input"],
    invalidate() {},
    handleInput(data) {
      this.typed += data;
    },
    handleMouse: (event) => (event.type === "press" ? { handled: true, focus: true } : undefined),
  };
  const scroll = new tui.ScrollView(document, { primary: true, follow: "end" });
  /** The place of the input field, which Pi gives to a dialog together with the keyboard. */
  const slot = new tui.Container();
  slot.addChild(editor);
  const place = (component) => {
    slot.clear();
    slot.addChild(component);
    screen.setFocus(component);
    screen.requestRender();
  };
  const root = new tui.VStack([
    { component: scroll, basis: 0, grow: 1, minSize: 1 },
    { component: slot, basis: "auto" },
  ]);
  if (mode === "fullscreen") screen.setLayoutRoot(root);
  else {
    screen.addChild(document);
    screen.addChild(slot);
  }
  screen.setFocus(editor);
  screen.start();
  const stages = [],
    opened = [];
  let closed = 0;
  const ui = {
    theme: dark,
    custom: (factory, options) =>
      new Promise((resolve) => {
        const handle = { hide() {} };
        const component = factory(screen, dark, {}, () => {
          handle.hide();
          resolve();
        });
        handle.hide = screen.showOverlay(component, options.overlayOptions).hide;
      }),
  };
  const scope = sessionScope(tempDir(t), { ui, screen, settings: { "keys.viewer": "ctrl+shift+v" } });
  const viewer = new Viewer({
    scope,
    layout: new Panel(scope),
    chat: { toggle: () => viewer.setVisible(!viewer.isOpen, true) },
    copy: (text) => copied.push(text),
    closed: () => {
      closed++;
    },
    invalidated() {},
    external: (item) => (item.kind === "page" ? { label: "Browser", run: () => opened.push(item.key) } : undefined),
    stage(item, host) {
      const stage = {
        item,
        host,
        keys: [],
        events: [],
        area: undefined,
        disposed: false,
        question: undefined,
        answers: [],
        takesKeys: item.kind === "page",
        buttons: [{ label: "Fit", run: () => stage.keys.push("button") }],
        render(area) {
          stage.area = area;
          return Array.from({ length: area.rows }, (_, row) =>
            `${item.key}${row}`.padEnd(area.columns, ".").slice(0, area.columns),
          );
        },
        status: () => "the status",
        hint: () => "the hint",
        key(data) {
          stage.keys.push(data);
          return stage.takesKeys;
        },
        mouse(event) {
          stage.events.push([event.type, event.x, event.y]);
          return event.type === "press"
            ? { handled: true, capture: true, focus: true }
            : { handled: true, render: false };
        },
        ask(text) {
          stage.question = {
            title: "The page asks",
            text,
            yes: "yes",
            answer(accept) {
              stage.answers.push(accept);
              stage.question = undefined;
            },
          };
        },
        dispose() {
          stage.disposed = true;
        },
      };
      stages.push(stage);
      return stage;
    },
  });
  t.after(() => {
    viewer.close();
    screen.stop();
  });
  const lines = () => {
    screen.renderNow();
    return (mode === "fullscreen" ? screen.getScreenLines() : terminal.writes.join("").split("\n")).map(strip);
  };
  const send = (code, x, y, end = "M") => terminal.input(`\x1b[<${code};${x + 1};${y + 1}${end}`);
  return {
    scope,
    terminal,
    screen,
    editor,
    place,
    root,
    scroll,
    viewer,
    stages,
    opened,
    copied,
    lines,
    send,
    get closed() {
      return closed;
    },
    get stage() {
      return stages.at(-1);
    },
    click(x, y) {
      send(0, x, y);
      send(0, x, y, "m");
    },
    show: (start = items[1], options = { placement: "side", focus: false }, all = items) =>
      viewer.show(
        {
          count: () => all.length,
          index: (key) => all.findIndex((item) => item.key === key),
          select: (index, selected) => selected(all.at(index)),
          start,
        },
        options,
      ),
  };
}
