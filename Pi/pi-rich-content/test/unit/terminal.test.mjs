import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalReport } from "../../src/terminal/terminal.ts";

const base = {
  protocol: "kitty",
  placeholders: true,
  cell: { widthPx: 9, heightPx: 18 },
  showImages: true,
  fullscreen: false,
};

test("Ghostty, Kitty and Rex use scroll-safe inline and display placeholders", () => {
  for (const env of [
    { TERM_PROGRAM: "Ghostty" },
    { TERM_PROGRAM: "kitty" },
    { TERM_PROGRAM: "rex" },
    { KITTY_WINDOW_ID: "7" },
  ]) {
    const report = terminalReport({ ...base, env });
    assert.equal(report.path, "kitty-placeholders");
    assert.match(report.reason, /placeholders/u);
    assert.deepEqual(report.setup, []);
  }
  assert.equal(terminalReport({ ...base, env: { TERM_PROGRAM: "rex" } }).program, "Rex");
});

test("iTerm2 gets display blocks and Apple Terminal gets actionable setup steps", () => {
  const iterm = terminalReport({
    ...base,
    env: { TERM_PROGRAM: "iTerm.app" },
    protocol: "iterm2",
    placeholders: false,
  });
  assert.equal(iterm.path, "blocks");
  assert.match(iterm.reason, /display blocks/u);
  const fullscreen = terminalReport({
    ...base,
    env: { TERM_PROGRAM: "iTerm.app" },
    protocol: "iterm2",
    placeholders: false,
    fullscreen: true,
  });
  assert.match(fullscreen.reason, /fullscreen/u);
  assert.equal(fullscreen.path, "text");

  const apple = terminalReport({
    ...base,
    env: { TERM_PROGRAM: "Apple_Terminal" },
    protocol: null,
    placeholders: false,
  });
  assert.equal(apple.program, "Apple Terminal");
  assert.equal(apple.path, "text");
  assert.ok(apple.setup.some((line) => line.includes("ghostty")));
  assert.ok(apple.setup.some((line) => line.includes("pi --continue")));
});

test("disabled images, unknown terminals and multiplexers never promise raster math", () => {
  const disabled = terminalReport({ ...base, env: { TERM_PROGRAM: "Ghostty" }, showImages: false });
  assert.equal(disabled.path, "text");
  assert.match(disabled.reason, /showImages/u);
  assert.ok(disabled.setup.some((line) => line.includes("Show images")));

  const unknown = terminalReport({
    ...base,
    env: { TERM_PROGRAM: "something-new" },
    protocol: null,
    placeholders: false,
  });
  assert.equal(unknown.path, "text");
  assert.match(unknown.reason, /did not detect/u);
  assert.ok(unknown.setup.some((line) => line.includes("PI_IMAGE_PROTOCOL")));

  const wez = terminalReport({ ...base, env: { TERM_PROGRAM: "WezTerm" }, protocol: "kitty", placeholders: false });
  assert.equal(wez.path, "blocks");
  assert.ok(wez.setup.some((line) => line.includes("Ghostty")));
});
