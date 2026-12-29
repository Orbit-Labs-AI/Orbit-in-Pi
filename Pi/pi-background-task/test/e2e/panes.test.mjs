import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { e2e, piWithTasks } from "../support/pi.mjs";

const REX = fileURLToPath(new URL("../../../../scripts/pi/testkit/rex.mjs", import.meta.url));

test(
  "in Rex a task's pane opens beside Pi and shows its terminal, read-only until the user wants to type",
  e2e,
  async (t) => {
    const start = (name) =>
      `return await tools.task_start({ command: "echo ${name} is up; exec cat", name: "${name}" })`;
    const { pi } = await piWithTasks(t, {
      scripts: { one: start("one"), two: start("two"), three: start("three") },
      programs: { rex: `#!/bin/sh\nexec '${process.execPath}' '${REX}' "$@"\n` },
      env: { REX_BLOCK: FakeRex.PI },
    });
    const state = join(pi.root, "rex.json");
    pi.env.FAKE_REX_STATE = state;
    const rex = () => new FakeRex({ state: existsSync(state) ? readJson(state) : undefined });
    const shows = (layout) =>
      until(
        () => rex().picture === layout,
        () => rex().picture,
      );
    const program = (label) => Object.values(rex().state.programs).find((pane) => pane.label === label);
    const ui = pi.terminal(t, { columns: 40, rows: 24 });
    await ui.see("fixture");
    ui.send("one");
    await ui.see("● one");
    ui.send("/bg panes status");
    await ui.see(/Automatic panes on/);
    assert.equal(rex().picture, "pi", "a phone keeps the whole window");
    ui.clickOn("● one");
    await ui.see(/─ ● one[^]*one is up/, "a tap opens the output inside Pi");
    assert.equal(rex().picture, "pi");
    ui.key("Escape");
    await ui.see((view) => !view.includes("─ ● one") && view.includes("● one"));
    ui.resize(100, 48);
    await ui.see("Automatic panes on, read-only; 0 task panes open.");
    ui.clickOn("● one");
    await shows("pi | bg: one");
    assert.equal(rex().state.focused, FakeRex.PI, "the user goes on typing in Pi");
    await ui.see("● one");
    ui.clickOn("● one");
    await shows("pi");
    ui.clickOn("● one");
    await shows("pi | bg: one");

    const { command, env } = program("bg: one");
    assert.deepEqual([command.includes("read-only"), env], [true, { TMUX_TMPDIR: pi.env.TMUX_TMPDIR }]);
    const pane = Terminal.start(t, { command, env: pi.env, cwd: pi.root });
    await pane.see("one is up");
    pane.send("typed into a read-only pane");
    ui.send("/bg panes rw");
    await ui.see("New task panes attach interactively.");
    ui.send("two");
    await shows("pi | (bg: one / bg: two)");
    const typing = Terminal.start(t, { command: program("bg: two").command, env: pi.env, cwd: pi.root });
    await typing.see("two is up");
    typing.send("typed into an interactive pane");
    await typing.see(/typed into an interactive pane\n+typed into an interactive pane/, "what cat repeats");
    assert.doesNotMatch(pane.screen, /typed/);

    ui.send("/bg panes off");
    await ui.see("Automatic task panes are off.");
    ui.send("three");
    await ui.see(/● three +● two +● one/);
    ui.send("/bg panes status");
    await ui.see("Automatic panes off, interactive; 2 task panes open.");
    ui.send("/bg panes");
    await ui.see("Opened 1 task pane for 3 running tasks.");
    ui.send("/bg panes close");
    await ui.see("Closed 3 task panes; the tasks keep running.");
    await shows("pi");
    await ui.see(/● three +● two +● one/);
    ui.type(process.platform === "darwin" ? "\x1b[116;6u" : "\x1b[98;7u");
    await shows("pi | bg: three");
    await ui.exit();
  },
);
