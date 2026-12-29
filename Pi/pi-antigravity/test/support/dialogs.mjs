import assert from "node:assert/strict";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";

/**
 * Drives Pi's real fullscreen overlays, exactly one script per dialog, as a person who reads it first; `hasty` goes on as
 * if none had opened. A null step leaves it for AGY to close.
 */
export function dialogs(t, steps = [], size) {
  const screen = new Screen(t, size);
  const shown = [];
  const errors = [];
  let readMs = 0;
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + readMs);
  const read = () => (readMs += 1_000);
  const check = () => {
    assert.ifError(errors[0]);
    assert.ok(
      shown.every((view) => view.closed),
      "all dialogs were dismissed",
    );
  };
  // Last of all: Node skips what a test cleans up after a check that fails, and the next test would meet its plugin.
  t.after(() => t.after(check));
  const custom = async (factory, options) => {
    const step = steps[shown.length];
    const view = { kind: options.blocked.kind, closed: false };
    const overlap = shown.some((item) => !item.closed);
    shown.push(view);
    const answer = screen.ui.custom(
      (tui, theme, keys, done) =>
        factory(tui, theme, keys, (result) => {
          view.closed = true;
          done(result);
        }),
      options,
    );
    await Promise.resolve();
    view.text = screen.text;
    try {
      assert.equal(overlap, false, "the preceding dialog has closed");
      if (step === null) return await answer;
      if (step?.hasty) await step.hasty(screen, read);
      else read();
      if (typeof step === "function") await step(screen);
      else if (!step?.hasty)
        for (const key of step ?? ["escape"]) {
          screen.press(key);
          void screen.rows;
        }
      assert.ok(view.closed, `Keys ${step} left an open dialog:\n${screen.text}`);
    } catch (error) {
      errors.push(error);
      if (!view.closed) screen.press("escape", "escape", "escape");
    }
    return answer;
  };
  return { custom, shown, screen };
}
