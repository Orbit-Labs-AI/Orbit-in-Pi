import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { tui } from "./host.mjs";

class Terminal {
  columns = 60;
  rows = 40;
  kittyProtocolActive = false;
  start(input, resize) {
    this.input = input;
    this.resize = resize;
  }
  stop() {}
  async drainInput() {}
  write() {}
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

/** Pi's fullscreen TUI around `component`, with a clipboard that records what a selection copies. */
export function fullscreen(t, component, columns = 60) {
  const terminal = Object.assign(new Terminal(), { columns });
  const copied = [];
  const host = new tui.TuiAltScreen(terminal, false, tmpdir(), {
    copySelection: async (text) => {
      copied.push(text);
      return true;
    },
  });
  const root = new tui.Container();
  root.addChild(component);
  host.setLayoutRoot(new tui.ScrollView(root, { primary: true, follow: "none", scrollbar: "hidden" }));
  host.start();
  t.after(() => host.stop());
  host.renderNow(true);
  return { terminal, copied, screen: host, rows: root.render(terminal.columns).length };
}

/** Drags over every row and returns what Pi copied. */
export async function selectAll({ terminal, copied, rows }) {
  terminal.input("\x1b[<0;1;1M");
  terminal.input(`\x1b[<32;${terminal.columns};${rows}M`);
  terminal.input(`\x1b[<0;${terminal.columns};${rows}m`);
  for (let attempt = 0; attempt < 100 && !copied.length; attempt++) await pause(5);
  return copied.at(-1) ?? "";
}
