import assert from "node:assert/strict";
import { test } from "node:test";
import { choosePlace } from "../../src/pane/place.ts";

const rex = { TERM_PROGRAM: "rex", REX_BLOCK: "block:here" };
const kitty = { KITTY_WINDOW_ID: "3", KITTY_LISTEN_ON: "unix:/local" };
const wez = { TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "4" };
const tmux = { TMUX: "server", TMUX_PANE: "%7" };
const choose = (env, changes = {}) =>
  choosePlace({
    env,
    wanted: "pane",
    images: true,
    fullscreen: true,
    placeholders: true,
    tmuxGraphics: false,
    ...changes,
  });

test("the split belongs to the actual terminal, never stale inherited variables", () => {
  for (const [env, driver] of [
    [rex, "Rex"],
    [kitty, "Kitty"],
    [wez, "WezTerm"],
    [{ ...rex, ...tmux }, "tmux"],
  ]) {
    const chosen = choose(env, { fullscreen: false, tmuxGraphics: true });
    assert.deepEqual([chosen.place, chosen.driver], ["pane", driver]);
  }
  for (const env of [{ ...rex, TERM_PROGRAM: "ghostty" }, { KITTY_WINDOW_ID: "5" }, { TERM_PROGRAM: "WezTerm" }, {}])
    assert.equal(choose(env).place, "dock");
  assert.equal(choose({ ...rex, ...tmux }, { placeholders: false }).place, "window");
  assert.equal(choose(wez, { placeholders: false }).place, "window");
  assert.equal(choose(rex, { images: false }).place, "window");
  assert.equal(choose({}, { fullscreen: false }).place, "window");
});

test("an override cannot add a split or graphics, and a refused split explains the fallback", () => {
  assert.equal(choose(rex, { wanted: "window" }).place, "window");
  assert.equal(choose(rex, { columns: 60, rows: 43 }).place, "dock");
  assert.equal(choose(rex, { columns: 60, rows: 44 }).place, "pane");
  assert.equal(choose(rex, { columns: 96, rows: 30 }).place, "pane");
  assert.equal(choose(rex, { wanted: "dock" }).place, "dock");
  assert.equal(choose(kitty, { wanted: "dock", fullscreen: false }).driver, "Kitty");
  assert.equal(choose({}, { wanted: "pane" }).place, "dock");
  const fallback = choose(rex, { failed: "Rex split unavailable" });
  assert.equal(fallback.place, "dock");
  assert.match(fallback.reason, /Rex split unavailable/);
  assert.equal(choose(rex, { failed: "no command", fullscreen: false }).place, "window");
});
