import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { answer, e2e, piWithMetrics } from "../support/pi.mjs";

const THINKING = /^── [·✢✳✶✻✽] \S.*… ─/m;
const WORKING = /^── [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working ─/m;
const ANY = /^── \S/m;

test(
  "Pi's working indicator tells thinking from writing, and Esc in the middle of a thought leaves none",
  e2e,
  async (t) => {
    const pi = await piWithMetrics(t, { respond: () => answer(80, { before: 700 }) });
    const ui = pi.terminal(t);
    await ui.see("TTFT");
    ui.send("Think, then write.");
    assert.doesNotMatch(await ui.see(THINKING, "a glyph and a word while it thinks"), /Some words/);
    assert.match(await ui.see(WORKING, "Pi's own while it writes"), /Some words/);
    ui.key("Escape");
    await ui.see((screen) => !ANY.test(screen), "none after an abort");
    ui.send("Think again.");
    await ui.see(THINKING, "thinking again");
    ui.key("Escape");
    await ui.see((screen) => !ANY.test(screen), "none after an abort in the middle of a thought");
    // The indicator outlasts a thought by a second, and must not come back after that.
    await delay(1500);
    assert.doesNotMatch(ui.screen, ANY);
    await ui.exit();
  },
);
