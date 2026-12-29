import assert from "node:assert/strict";
import { cpSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { paleWords } from "../support/contrast.mjs";
import { answer, e2e, hasFooter, piWithMetrics, PLUGIN } from "../support/pi.mjs";

const THEMES = fileURLToPath(new URL("../support/theme-extension.ts", import.meta.url));
/** What each tab shows and no other does. */
const TABS = [
  /Context left/,
  /agent +kind +/,
  /contents +tokens/,
  /turns, context/,
  /█ new +░ cached/,
  /No script yet/,
];

const REX = fileURLToPath(new URL("../../../../scripts/pi/testkit/rex.mjs", import.meta.url));

/** Pi in a Rex that only keeps its layout; `pane` runs what the dashboard's pane would. */
async function piInRex(t, options) {
  const pi = await piWithMetrics(t, {
    programs: { rex: `#!/bin/sh\nexec '${process.execPath}' '${REX}' "$@"\n` },
    env: { REX_BLOCK: FakeRex.PI },
    ...options,
  });
  const state = join(pi.root, "rex.json");
  pi.env.FAKE_REX_STATE = state;
  const rex = () => new FakeRex({ state: existsSync(state) ? readJson(state) : undefined });
  const shows = (layout) =>
    until(() => {
      try {
        return rex().picture === layout;
      } catch {
        return false; // The fake is writing its state.
      }
    }, layout);
  /** The program of the latest pane in a terminal, and the folder with its socket. */
  const pane = () => {
    const { command } = Object.values(rex().state.programs).at(-1);
    const [, , socket] = command;
    const terminal = Terminal.start(t, { command, env: pi.env, cwd: pi.root, columns: 110, rows: 40 });
    return Object.assign(terminal, { folder: dirname(socket) });
  };
  return { pi, shows, pane };
}

test(
  "the pane beside Pi shows a reply as it comes, reads it in the Inspector, and goes when the user quits it",
  e2e,
  async (t) => {
    const { pi, shows, pane } = await piInRex(t, { respond: () => answer(20) });
    const ui = pi.terminal(t, { session: "work" });
    await ui.see(hasFooter, "the footer");
    ui.send("/metrics pane");
    await ui.see("Pi Metrics live side-pane open in Rex");
    await shows("pi | pi-metrics");
    const dashboard = pane();
    await dashboard.see(/loopback\/fixture[^]*1 Overview[^]*Context left/);
    ui.send("Say something.");
    await dashboard.see(/now ≈[\d.]+ tok\/s/, "the live rate");
    await dashboard.see(/Requests +1\b/, "the finished request");
    dashboard.key("4");
    await dashboard.see(/Say something\.[^]*Some words\./);
    dashboard.key("End", "Enter");
    await dashboard.see(/Reasoning \/ Thinking/);
    dashboard.clickOn("5 Trajectory");
    await dashboard.see(/Step[^]*1 of 1/);
    dashboard.resize(40, 12);
    await dashboard.see(/5 Trajectory More \d/);
    dashboard.clickOn("More");
    await dashboard.see(/─ Tabs ─/, "a menu lower than the pane");
    dashboard.clickOn("Context");
    await dashboard.see(/3 Context[^]*contents +tokens/, "the tab that was tapped");
    assert.equal(existsSync(dashboard.folder), true);
    dashboard.key("q");
    await shows("pi");
    assert.equal(existsSync(dashboard.folder), false);
    ui.send("/metrics pane toggle");
    await ui.see("Pi Metrics live side-pane opened in Rex.");
    await shows("pi | pi-metrics");
    const again = pane();
    await again.see(/Requests +1\b/);
    await ui.exit();
    assert.equal(existsSync(again.folder), false, "nothing stays behind when Pi ends");
    await shows("pi");
  },
);

test("the pane ends with a Pi that was killed, and removes what that could not", e2e, async (t) => {
  const { pi, shows, pane } = await piInRex(t);
  const ui = pi.terminal(t);
  await ui.see(hasFooter, "the footer");
  ui.send("/metrics pane");
  await shows("pi | pi-metrics");
  const dashboard = pane();
  await dashboard.see("1 Overview");
  assert.equal(existsSync(dashboard.folder), true);
  process.kill(Number(ui.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_pid}")), "SIGKILL");
  await until(() => !existsSync(dashboard.folder), "its folder is gone");
  await until(() => dashboard.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_dead}").trim() === "1", "its end");
});

test(
  "a Pi that runs on while its package is replaced has the dashboard and commands it started with",
  e2e,
  async (t) => {
    const { pi, shows, pane } = await piInRex(t, { tools: [] });
    const installed = join(pi.root, "installed");
    cpSync(packedTool(PLUGIN), installed, { recursive: true });
    await pi.cli(["install", installed]);
    const ui = pi.terminal(t, { installed: true, session: "work" });
    await ui.see(hasFooter, "the footer");
    // What a session may not need loads a second after the start, which nothing shows.
    await delay(2_000);
    rmSync(join(installed, "src"), { recursive: true });
    ui.send("Say something.");
    await ui.see("OUT 24");
    ui.send("/metrics pane");
    await shows("pi | pi-metrics");
    const dashboard = pane();
    await dashboard.see(/loopback\/fixture[^]*1 Overview[^]*Requests +1\b/);
    dashboard.key("q");
    await shows("pi");
    ui.send("/metrics footer off");
    await ui.see((screen) => !hasFooter(screen), "Pi's own footer");
    await ui.exit();
  },
);

test("outside Rex the dashboard opens over Pi, with keys and clicks, and closes with its shortcut", e2e, async (t) => {
  const pi = await piWithMetrics(t, { config: { keys: { dashboard: "alt+d" } } });
  const ui = pi.terminal(t, { session: "work", columns: 130, rows: 45 });
  await ui.see(hasFooter, "the footer");
  ui.send("Say something.");
  await ui.see("OUT 24");
  ui.type("\x1bd");
  await ui.see(/1 Overview[^]*Requests +1\b/);
  const tabs = ui.rows.findIndex((row) => row.includes("1 Overview"));
  assert.match(ui.rows[tabs - 1], /loopback\/fixture/, "the session row above the tabs fits");
  assert.equal(ui.rows[tabs + 1].trim(), "", "nothing of the chat is beside it");
  ui.clickOn("3 Context");
  await ui.see(/User Messages/);
  ui.key("4");
  await ui.see(/turns, context[^]*Some words\./);
  ui.key("?");
  await ui.see(/zoom into the calls/);
  ui.key("Escape");
  await ui.see(/turns, context/);
  ui.type("\x1bd");
  await ui.see((screen) => !screen.includes("1 Overview") && hasFooter(screen), "back in Pi");
  assert.equal(pi.model.requests.length, 1);
  await ui.exit();
});

async function everyTabIsReadable(terminal, theme, ansi) {
  for (const [at, tab] of TABS.entries()) {
    terminal.key(String(at + 1));
    await terminal.see(tab);
    assert.deepEqual(paleWords(ansi(), theme), {}, `tab ${at + 1}`);
  }
}

for (const [theme, other] of [
  ["light", "dark"],
  ["dark", "light"],
]) {
  test(`with a ${theme} theme every word of the dashboard over Pi can be read`, e2e, async (t) => {
    const pi = await piWithMetrics(t, { settings: { theme } });
    const ui = pi.terminal(t, { session: "work", columns: 130, rows: 45 });
    await ui.see(hasFooter, "the footer");
    ui.send("Say something.");
    await ui.see("OUT 24");
    ui.send("/metrics pane");
    await ui.see("1 Overview");
    await everyTabIsReadable(ui, theme, () => {
      const title = ui.rows.findIndex((row) => row.includes("1 Overview")) - 1;
      const keys = ui.rows.findLastIndex((row) => /q close|Esc back/.test(row));
      assert.ok(title >= 0 && keys > title, ui.screen);
      return ui.ansi
        .split("\n")
        .slice(title, keys + 1)
        .join("\n");
    });
    ui.key("q");
    await ui.see((screen) => !screen.includes("1 Overview"), "Pi again");
    await ui.exit();
  });

  test(
    `with a ${theme} theme every word in the pane can be read, and it follows when the user takes a ${other} one`,
    e2e,
    async (t) => {
      const { pi, shows, pane } = await piInRex(t, { settings: { theme }, extensions: [THEMES] });
      const ui = pi.terminal(t, { session: "work" });
      await ui.see(hasFooter, "the footer");
      ui.send("Say something.");
      await ui.see("OUT 24");
      ui.send("/metrics pane");
      await shows("pi | pi-metrics");
      const dashboard = pane();
      await everyTabIsReadable(dashboard, theme, () => dashboard.ansi);
      ui.send(`/take-theme ${other}`);
      await until(() => !Object.keys(paleWords(dashboard.ansi, other)).length, `the colors for a ${other} theme`);
      await ui.exit();
    },
  );
}
