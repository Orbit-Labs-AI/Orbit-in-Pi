import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { DEAD, TOGGLE, withPage } from "../support/viewer-session.mjs";

for (const [how, runs] of [
  ["the viewer's own program", "waiting"],
  ["a shell", "shell"],
])
  test(
    `after a restart of Rex that left ${how}, the page is back in the same place`,
    { timeout: 45_000 },
    async (t) => {
      const f = await withPage(t);
      f.place("left", 0.35);
      f.viewer.resize(63, 36);
      await until(() => f.saved()?.stand.side === "left", "Pi knows where the user put the pane");
      await f.advance(f.viewer, 1);
      const { picture, shares } = f.rex();
      const block = await f.restart([f.ui, f.viewer], f[runs]);
      const requests = f.pi.model.requests.length;

      const ui = f.start();
      await ui.see("Look at the page.");
      await until(() => f.rex().panes[0] !== block, "Pi has taken the pane over", { timeoutMs: 9000 });
      const again = await f.pane();
      await f.advance(again, 2);
      assert.doesNotMatch(ui.screen, /Plans writing…/);
      assert.equal(f.rex().picture, picture, "no second pane");
      assert.deepEqual(f.rex().shares, shares);
      assert.equal(f.rex().state.focused, FakeRex.PI);
      if (runs === "waiting") await until(() => DEAD(f.left), "the waiting program has nothing to wait for");
      assert.equal(f.pi.model.requests.length, requests, "the model hears nothing of it");
      ui.type("typed at the prompt");
      await ui.see("typed at the prompt");
      ui.key("C-c");
      await ui.see((view) => !view.includes("typed at the prompt"), "the prompt is empty again");
      await ui.exit();
      await until(() => DEAD(again) && f.rex().picture === "pi", "the pane ends with Pi");
      assert.equal(f.saved().pi, undefined, "and is remembered for the next time");
    },
  );

test(
  "a restart brings back no viewer that was hidden, and leaves a shell the user works in alone",
  { timeout: 45_000 },
  async (t) => {
    const f = await withPage(t);
    const busy = async () => ({
      ...(await f.shell()),
      foreground: { pid: 7, name: "ssh" },
      ancestors: [{ name: "zsh" }],
    });
    const block = await f.restart([f.ui, f.viewer], busy);
    const ui = f.start();
    await until(() => f.rex().panes.length === 2, "a pane beside the one in use", { timeoutMs: 12_000 });
    const viewer = await f.pane();
    assert.ok(f.rex().panes.includes(block));
    assert.equal(f.rex().state.focused, FakeRex.PI);
    ui.type(TOGGLE);
    await until(() => DEAD(viewer) && f.rex().panes.length === 1, "hidden");
    assert.equal(f.saved(), undefined);
    await ui.exit();
    const again = f.start();
    await again.see("Look at the page.");
    const calls = f.calls();
    await again.exit();
    assert.deepEqual(f.calls(), calls, "nothing to bring back, nothing to ask Rex");
  },
);
