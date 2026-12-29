import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { split } from "../../src/pane/launch.ts";
import { REX } from "../support/pi.mjs";

async function inRex(t, columns) {
  const folder = tempDir(t);
  const state = join(folder, "rex.json");
  writeFileSync(join(folder, "rex"), `#!/bin/sh\nexec '${process.execPath}' '${REX}' "$@"\n`, { mode: 0o755 });
  setEnv(t, { PATH: `${folder}:${process.env.PATH}`, REX_BLOCK: FakeRex.PI, FAKE_REX_STATE: state });
  const strip = Symbol.for("orbit.rex.side-strip.v1");
  delete globalThis[strip];
  t.after(() => {
    delete globalThis[strip];
    delete process.stdout.columns;
  });
  const rex = () => new FakeRex(existsSync(state) ? { state: JSON.parse(readFileSync(state, "utf8")) } : {});
  const resize = (value = columns) => {
    columns = value;
    const beside = rex().picture.includes("|");
    const width = Math.round(columns * (beside ? rex().shares.pi : 1));
    Object.defineProperty(process.stdout, "columns", { value: width, configurable: true });
    process.stdout.emit("resize");
  };
  resize();
  const open = (stand, focus = false) =>
    split({ driver: "Rex", focus, agentDir: folder, stand }, [process.execPath, "-e", "process.stdin.resume()"]);
  let program = await open();
  resize();
  let last;
  return {
    rex,
    resize,
    /** The user moves the pane. */
    place(side, share, focused = FakeRex.PI) {
      const [viewer] = rex().panes;
      const [pi, pane] = [{ block_id: FakeRex.PI }, { block_id: viewer }];
      const first = side === "left" || side === "above";
      const split = {
        split_id: "split:user",
        direction: side === "left" || side === "right" ? "horizontal" : "vertical",
        ratio: first ? share : 1 - share,
        before: first ? pane : pi,
        after: first ? pi : pane,
      };
      writeFileSync(state, JSON.stringify({ ...rex().state, layout: { split }, focused: focused || viewer }));
      resize();
    },
    async hide() {
      last = await program.position(true);
      await program.close();
      resize();
    },
    async show(keyboard = true, stand = { place: "pane", ...last.place }) {
      program = await open(stand, keyboard && last.keyboard);
      resize();
    },
  };
}

test("a Rex pane comes back at the side and with the width the user gave it", async (t) => {
  const f = await inRex(t, 160);
  for (const [side, picture] of [
    ["left", "Viewer | pi"],
    ["below", "pi / Viewer"],
    ["above", "Viewer / pi"],
    ["right", "pi | Viewer"],
  ]) {
    f.place(side, 0.35);
    await f.hide();
    await f.show();
    assert.equal(f.rex().picture, picture);
    assert.equal(f.rex().shares.Viewer, 0.35, side);
  }
  await f.hide();
  f.resize(80);
  await f.show();
  assert.equal(f.rex().picture, "pi / Viewer", "a window that is narrow by now has no room beside the chat");
});

test("a page out of the dock is as wide as it was there, and leaves the chat its columns", async (t) => {
  const f = await inRex(t, 160);
  for (const [share, expected] of [
    [0.3, 0.3],
    [0.8, 0.65],
  ]) {
    await f.hide();
    await f.show(true, { place: "dock", full: false, share });
    assert.deepEqual([f.rex().picture, f.rex().shares.Viewer], ["pi | Viewer", expected]);
  }
});

test("a Rex pane that comes back has the keyboard only if it had it before and nobody is writing", async (t) => {
  const f = await inRex(t, 160);
  for (const [had, free, has] of [
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ]) {
    f.place("right", 0.4, had ? f.rex().panes[0] : FakeRex.PI);
    await f.hide();
    await f.show(free);
    assert.equal(f.rex().state.focused, has ? f.rex().panes[0] : FakeRex.PI);
  }
});

test("tmux puts a pane back at its side, with its size and the keyboard it had, also one that was zoomed", async (t) => {
  const folder = tempDir(t);
  const command = [process.execPath, "-e", "process.stdin.resume()"];
  const terminal = Terminal.start(t, { command, env: process.env, cwd: folder, columns: 200, rows: 50 });
  const tmux = (...args) => terminal.tmux(...args).trim();
  tmux("set-option", "-g", "allow-passthrough", "on");
  const chat = tmux("display-message", "-p", "#{pane_id}");
  setEnv(t, { TMUX: tmux("display-message", "-p", "#{socket_path},#{pid},0"), TMUX_PANE: chat });
  const open = (stand, focus = false) => split({ driver: "tmux", focus, stand, agentDir: folder }, command);
  let program = await open();
  const panes = () =>
    Object.fromEntries(
      tmux("list-panes", "-F", "#{pane_id} #{pane_left} #{pane_top} #{pane_width} #{pane_height} #{pane_active}")
        .split("\n")
        .map((line) => [line.split(" ")[0] === chat ? "chat" : "viewer", line.split(" ").slice(1).join(" ")]),
    );
  let viewer = tmux("list-panes", "-F", "#{pane_id}").split("\n").at(-1);
  assert.deepEqual(panes(), { chat: "0 0 99 50 1", viewer: "100 0 100 50 0" });
  const windows = () => tmux("display-message", "-p", "#{session_windows}");
  /** The user moves the viewer. */
  const place = (where, size, ...more) => {
    tmux("break-pane", "-d", "-s", viewer);
    tmux("join-pane", ...more, where, "-l", size, "-s", viewer, "-t", chat);
  };
  const again = async (free = true) => {
    const last = await program.position(true);
    await program.close();
    assert.deepEqual(Object.keys(panes()), ["chat"]);
    assert.equal(windows(), "1");
    program = await open(last.place, last.keyboard && free);
    viewer = tmux("list-panes", "-F", "#{pane_id}")
      .split("\n")
      .find((id) => id !== chat);
  };
  for (const [where, size, is] of [
    ["-h", "70", { chat: "0 0 129 50 1", viewer: "130 0 70 50 0" }],
    ["-hb", "61", { chat: "62 0 138 50 1", viewer: "0 0 61 50 0" }],
    ["-v", "13", { chat: "0 0 200 36 1", viewer: "0 37 200 13 0" }],
    ["-vb", "17", { chat: "0 18 200 32 1", viewer: "0 0 200 17 0" }],
  ]) {
    place(where, size, "-d");
    assert.deepEqual(panes(), is);
    await again();
    assert.deepEqual(panes(), is, where);
  }
  place("-h", "70");
  const typing = panes();
  assert.match(typing.viewer, /1$/);
  tmux("resize-pane", "-Z", "-t", viewer);
  await again();
  assert.deepEqual(panes(), typing, "the zoom is no place");
  await again(false);
  assert.match(panes().chat, /1$/, "somebody is writing at the prompt");
});
