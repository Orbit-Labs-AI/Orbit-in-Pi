import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { tui, piVersion, plainTheme } from "../support/host.mjs";

function renderer(t, kitty) {
  const oldCaps = tui.getCapabilities();
  const oldCell = tui.getCellDimensions();
  tui.setCapabilities({ images: kitty ? "kitty" : null, trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => kitty,
    placeholders: () => kitty,
    foreground: () => "#dddddd",
    sequence: () => {},
    math: (request) => (kitty ? typesetCells({ ...request, ...request.cells }) : undefined),
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(oldCaps);
    tui.setCellDimensions(oldCell);
  });
  return (source) =>
    new tui.Markdown(source, 0, 0, plainTheme, undefined, {
      transform: (value) =>
        adapter.transform(value, { messageType: "assistant", isStreaming: false, availableWidth: 60 }),
    }).render(60);
}

for (const kitty of [false, true]) {
  test(`\\(…\\) and \\[…\\] typeset exactly like $…$ and $$…$$ with ${kitty ? "formula images" : "text math"}`, (t) => {
    const render = renderer(t, kitty);
    const inline = render("Energy \\(E=mc^2\\) holds.");
    assert.deepEqual(inline, render("Energy $E=mc^2$ holds."));
    assert.doesNotMatch(inline.map(strip).join("\n"), /\\[()]|E=mc\^2/, "the formula is typeset, not shown as source");
    assert.deepEqual(render("\\[\n\\int_0^1 x\\,dx\n\\]"), render("$$\n\\int_0^1 x\\,dx\n$$"));
    assert.deepEqual(render("\\[\\int_0^1 x\\,dx\\]"), render("$$\\int_0^1 x\\,dx$$"));
  });
}
