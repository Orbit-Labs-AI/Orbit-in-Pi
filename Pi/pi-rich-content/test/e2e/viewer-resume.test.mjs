import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { DEAD, pidOf, TOGGLE, withPage } from "../support/viewer-session.mjs";

test(
  "a session resumed after quitting or a crash has its page beside it again, where it was",
  { timeout: 50_000 },
  async (t) => {
    const f = await withPage(t, { mode: "regular" });
    await f.advance(f.viewer, 1);
    f.ui.type(TOGGLE);
    await until(() => DEAD(f.viewer) && f.rex().picture === "pi", "the user puts it away for a while");
    assert.equal(f.saved(), undefined);
    f.ui.type(TOGGLE);
    await until(() => f.rex().panes.length, "a new pane");
    await f.pane();
    await until(() => f.saved()?.spot?.[0]?.top > 0.2, "the place in the page is known again");
    // Swapping two equal panes does not send a resize.
    f.place("left", 0.5);
    const { shares } = f.rex();
    await f.ui.exit();
    await until(() => f.rex().picture === "pi", "the pane ended with Pi");
    assert.equal(f.saved().stand.side, "left");
    const ui = f.start();
    await until(() => f.rex().picture === "Viewer | pi", "the page is back", { timeoutMs: 9000 });
    const viewer = await f.pane();
    await f.advance(viewer, 2);
    assert.deepEqual(f.rex().shares, shares);
    assert.equal(f.rex().state.focused, FakeRex.PI);

    const second = f.start();
    await second.see("Look at the page.");
    await second.see("Fixture ready");
    assert.equal(f.rex().panes.length, 1, "another Pi with the same session leaves it to the first");
    await second.exit();
    assert.equal(f.saved().pi.pid, pidOf(ui));

    process.kill(pidOf(ui), "SIGKILL");
    await until(() => DEAD(viewer), "the viewer ends with a Pi that crashed");
    const [left] = f.rex().panes;
    f.drop(left);
    f.start();
    await until(() => f.rex().picture === "Viewer | pi", "the page is back after the crash", { timeoutMs: 9000 });
    await f.pane();
  },
);

test("closing the pane in Rex and then quitting Pi leaves no page to reopen", { timeout: 30000 }, async (t) => {
  const f = await withPage(t);
  f.drop(f.rex().panes[0]);
  await f.viewer.close();
  await f.ui.exit();
  assert.equal(f.saved(), undefined);
});

test(
  "the dock comes back beside the chat, never over it, and leaves the keyboard at the prompt",
  { timeout: 50_000 },
  async (t) => {
    // Pi takes its screen down before it stops its extensions one after another, and others can come first.
    const other = join(tempDir(t), "other.ts");
    writeFileSync(
      other,
      'export default (pi) => pi.on("session_shutdown", () => new Promise((done) => setTimeout(done, 300)))',
    );
    const f = await withPage(t, { viewer: { place: "dock" }, first: [other] });
    await f.ui.see(/Plans .*Close/, "the page in Pi's own screen");
    await f.ui.exit();
    const ui = f.start({ columns: 80 });
    await ui.see("Look at the page.");
    ui.type("in a narrow window");
    await ui.see("in a narrow window");
    assert.doesNotMatch(ui.screen, /Plans .*Close/);
    ui.resize(180, 48);
    await ui.see(/Plans .*Close/, "there is room", 9000);
    ui.type(" and in a wide one");
    await ui.see("in a narrow window and in a wide one");
  },
);

test(
  "a file that is gone is named in one line, and another Pi may have a session that was left with /new",
  { timeout: 50_000 },
  async (t) => {
    let shown;
    const respond = ({ messages }) =>
      messages.at(-1).role === "tool" ? "Look at the page." : { tool: "artifact", args: { path: shown } };
    const f = await withPage(t, {
      respond,
      title: "notes",
      before({ pi }) {
        shown = join(pi.project, "notes.html");
        writeFileSync(shown, '<body style="height:4000px"><h1>Notes');
      },
    });
    f.ui.send("/new");
    await until(() => DEAD(f.viewer) && f.rex().picture === "pi", "the page belongs to the old session");
    const other = f.start();
    await until(() => f.rex().picture === "pi | Viewer", "the old session is free", { timeoutMs: 9000 });
    await f.pane("notes");
    await other.exit();
    rmSync(shown);
    const last = f.start();
    await last.see(/had “notes” open\. Its file is gone: .*notes\.html/);
    assert.equal(f.saved(), undefined);
    assert.equal(f.rex().picture, "pi");
  },
);
