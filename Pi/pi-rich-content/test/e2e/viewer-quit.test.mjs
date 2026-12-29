import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { DEAD, letGo, pidOf, TOGGLE, viewerSession, withPage } from "../support/viewer-session.mjs";

const options = { timeout: 40_000 };
const DOCK = /│ Plans .*Close/;
/** The upper half is a text field that Enter sends to the chat, the lower one an empty page. */
const [FIELD, EMPTY] = [10, 40];
// A page can defer its timers. A click must still settle the text cursor before the next key.
const PAGE = `<body style="margin:0" onclick="localStorage.ticked = 'yes'"><input onfocus="window.setTimeout = () => 0" style="position:fixed;inset:0 0 auto;width:100%;height:50vh;font-size:40px"
  onkeydown="if (event.key === 'Enter') artifact.send(value)">`;

function respond({ messages }) {
  const last = messages.at(-1);
  if (last.role === "tool") return "Look at the page.";
  if (JSON.stringify(last.content).includes("From the artifact")) return "Received.";
  return { tool: "artifact", args: { title: "Plans", html: PAGE } };
}

/** A page beside the chat, which has the keyboard. */
async function docked(t) {
  const f = await viewerSession(t, { viewer: { place: "dock" }, respond });
  f.ui.send("Compare.");
  await f.ui.see("Look at the page.", "the answer", 9000);
  await f.ui.see((view) => DOCK.test(view) && view.includes("\u{10eeee}"), "the page", 9000);
  const left = f.ui.rows[0].indexOf("│ Plans");
  return {
    ...f,
    left,
    /** In the page, at so many rows from the top; it has the keyboard then. */
    async click(row) {
      f.ui.click(left + 20, row);
      await f.ui.see("Esc back to the chat", "the page has the keyboard", 5000);
    },
    async escape() {
      f.ui.key("Escape");
      await f.ui.see("Click to type in the page", "the chat has the keyboard", 5000);
    },
  };
}

test(
  "Ctrl+D leaves Pi from the page beside the chat, but not while the page or the prompt holds text",
  options,
  async (t) => {
    const { ui, click, escape } = await docked(t);
    await click(FIELD);
    ui.type("half");
    ui.key("C-d");
    ui.type("way");
    ui.key("Enter");
    await ui.see(/From the artifact[^]*halfway[^]*Received\./, "the text of the field, all of it", 9000);
    await escape();
    ui.type("a draft");
    await ui.see("a draft", undefined, 5000);
    await click(EMPTY);
    ui.key("C-d");
    await escape();
    ui.type(" stays");
    await ui.see("a draft stays", undefined, 5000);
    ui.key("C-u");
    await ui.see((view) => !view.includes("a draft stays"), "an empty prompt", 5000);
    await click(EMPTY);
    await ui.exit();
  },
);

test("Ctrl+D just after a click waits to see whether the click entered a field", options, async (t) => {
  const { ui, left } = await docked(t);
  // The mouse and the key can come in the same terminal read, before the browser has seen the click.
  const clickAndExit = (row) => {
    const mouse = `\x1b[<0;${left + 21};${row + 1}`;
    ui.type(`${mouse}M${mouse}m\x04`);
  };
  clickAndExit(FIELD);
  ui.type("still here");
  ui.key("Enter");
  await ui.see(/From the artifact[^]*still here[^]*Received\./, "the text entered after the click", 9000);
  clickAndExit(EMPTY);
  await until(() => DEAD(ui), "Pi ends after the click on empty space", { timeoutMs: 5000 });
  await ui.see("To resume this session:");
});

test("Ctrl+D in a document's Find leaves the keyboard in its field", options, async (t) => {
  let path;
  const { ui } = await withPage(t, {
    viewer: { place: "dock" },
    before({ pi }) {
      path = join(pi.project, "plans.md");
      writeFileSync(path, "# Plans\n\nBuild the bridge.");
    },
    respond: ({ messages }) =>
      messages.at(-1).role === "tool" ? "Look at the page." : { tool: "artifact", args: { path } },
  });
  await ui.see(/│ plans\.md .*Close/, "the document", 9000);
  const left = ui.rows[0].indexOf("│ plans");
  ui.click(left + 20, EMPTY);
  await ui.see("Esc back to the chat");
  const cursor = () => {
    const [x, y] = ui
      .tmux("display-message", "-p", "-t", "pi:0.0", "#{cursor_x} #{cursor_y}")
      .trim()
      .split(" ")
      .map(Number);
    return x > left && y < 10 ? x : 0;
  };
  ui.type("/Build");
  await until(cursor, "the cursor in Find");
  const before = cursor();
  ui.key("C-d");
  ui.type(" the bridge");
  await until(() => cursor() > before, "the rest of the search in the same field");
  ui.clickOn("Close");
  await ui.exit();
});

for (const stopped of ["viewer", "browser"])
  test(`a suspended ${stopped} cannot keep Pi running or outlive it`, options, async (t) => {
    const { ui, click } = await docked(t);
    await click(EMPTY);
    const processes = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().split(/\s+/));
    const child = (pid, part) => {
      const match = processes.find(
        ([, parent, ...command]) => Number(parent) === pid && command.join(" ").includes(part),
      );
      if (!match) throw new Error(`No child of ${pid} running ${part}`);
      return Number(match[0]);
    };
    const viewer = child(pidOf(ui), "pane/main.mjs");
    const pid = stopped === "viewer" ? viewer : child(viewer, "--remote-debugging-pipe");
    const gone = () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
        return true;
      }
    };
    process.kill(pid, "SIGSTOP");
    try {
      await ui.exit(5000);
      await until(gone, `the suspended ${stopped} ends with Pi`, { timeoutMs: 1000 });
    } finally {
      if (!gone()) process.kill(pid, "SIGCONT");
    }
  });

test("what is typed right after the viewer closed or hid is at the prompt", options, async (t) => {
  const { ui, click } = await docked(t);
  // Rex also reports that a key was let go. On a busy computer both are in one read, with the next key behind them.
  const pressed = (...keys) => keys.map((key) => key + letGo(key)).join("");
  for (const [round, away] of ["Close", "hide", "Close", "hide", "Close", "hide"].entries()) {
    if (round) {
      ui.type(TOGGLE);
      await ui.see(DOCK, "the page is back", 5000);
    }
    await click(EMPTY);
    const typed = `after ${away} ${round}`;
    if (away === "Close") {
      const press = `\x1b[<0;${ui.rows[0].indexOf("Close") + 1};1`;
      ui.type(`${press}M${press}m${pressed(...typed)}`);
    } else ui.type(pressed(TOGGLE, ...typed));
    await ui.see((view) => !DOCK.test(view) && view.split("\n").some((row) => row.trim() === typed), typed, 5000);
    ui.key("C-u");
    await ui.see((view) => !view.includes(typed), "an empty prompt", 5000);
  }
  await ui.exit();
});

test(
  "a Rex that does not answer keeps nobody in Pi, and the page still saves what the user did there",
  options,
  async (t) => {
    const f = await viewerSession(t, { respond });
    f.ui.send("Compare.");
    await until(() => f.rex().panes.length, "the viewer's pane", { timeoutMs: 9000 });
    const pane = await f.pane();
    await f.ui.see("Look at the page.", "the answer", 9000);
    pane.click(20, 30);
    pane.key("Tab");
    await pane.see("Keys go to the page", undefined, 5000);
    f.pi.program("rex", "#!/bin/sh\nexec sleep 30\n");
    await f.ui.exit(5000);
    const folder = join(f.pi.agentDir, "pi-rich-content", "artifact-state");
    const saved = () => existsSync(folder) && readdirSync(folder).map((name) => readJson(join(folder, name)).ticked);
    await until(
      () => String(saved()) === "yes",
      () => `the tick, not ${saved()}`,
      { timeoutMs: 3000 },
    );
  },
);
