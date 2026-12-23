import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { MAX_COMPONENT_IMAGES } from "../../src/markdown/formula-renderer.ts";
import { typesetCells } from "../../src/pictures/math-worker.mjs";
import { tui, sdk, sdkFile, piVersion, plainTheme } from "../support/host.mjs";
import { renderedCells } from "../support/terminal.mjs";
import { createTranslationCard } from "../support/translator.mjs";

const PLACEHOLDER = /\u{10eeee}/u;
const placeholderRun = (line) => (line.match(/\u{10eeee}[\u0300-\u036f]*/gu) ?? []).join("");

function fixture(t, overrides = {}) {
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  const oldProgram = process.env.TERM_PROGRAM;
  const oldWindow = process.env.KITTY_WINDOW_ID;
  process.env.TERM_PROGRAM = "Ghostty";
  delete process.env.KITTY_WINDOW_ID;
  const writes = [];
  const state = { ready: true, requests: [], warning: 0 };
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    foreground: () => "#dddddd",
    placeholders: () => true,
    sequence: (text) => writes.push(text),
    math: (request) => {
      state.requests.push(request);
      if (!state.ready) return undefined;
      try {
        return typesetCells({ ...request, ...request.cells });
      } catch {
        return undefined;
      }
    },
    warn: () => state.warning++,
    ...overrides,
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(oldCaps);
    if (oldProgram === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = oldProgram;
    if (oldWindow === undefined) delete process.env.KITTY_WINDOW_ID;
    else process.env.KITTY_WINDOW_ID = oldWindow;
  });
  const markdown = (source, options = {}) => {
    const context = { messageType: "assistant", isStreaming: false, availableWidth: 80, ...options.context };
    return new tui.Markdown(source, options.padding ?? 0, 0, options.theme ?? plainTheme, options.style, {
      ...options.native,
      transform: (value) => adapter.transform(value, context),
    });
  };
  return { adapter, markdown, state, writes };
}

const imageIds = (writes) =>
  writes.flatMap((text) => [...text.matchAll(/[?&,]i=(\d+)/g)].map((match) => Number(match[1])));
const noTransmission = (lines) => lines.every((line) => !line.includes("\x1b_G") && !line.includes("\x1b]1337;"));

test("display equations become centered placeholder cells transmitted out of band", async (t) => {
  const { markdown, writes } = fixture(t);
  const source = String.raw`$$\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}$$`;
  const lines = markdown(source).render(60);
  await Promise.resolve();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /^\x1b_Ga=T,f=100,q=2,U=1,/);
  assert.ok(noTransmission(lines));
  const rows = lines.filter((line) => PLACEHOLDER.test(line));
  assert.equal(rows.length, 3);
  for (const line of lines) assert.ok(tui.visibleWidth(line) <= 60);
  const cells = await renderedCells(lines, 60);
  const inked = cells.flat().filter((cell) => cell.text.codePointAt(0) === 0x10eeee);
  assert.equal(inked.length, 48, "16 columns × 3 rows");
  assert.ok(inked.every((cell) => cell.width === 1));
  assert.equal(inked[0].fg, imageIds(writes)[0] & 0xffffff);
  const first = cells.findIndex((row) => row.some((cell) => cell.text.codePointAt(0) === 0x10eeee));
  const last =
    cells.length -
    1 -
    [...cells].reverse().findIndex((row) => row.some((cell) => cell.text.codePointAt(0) === 0x10eeee));
  assert.equal(first, 0);
  assert.equal(last, cells.length - 1);
  assert.equal(cells[first][0].text.codePointAt(0), 0x20, "the block is centered");
});

test("inline formulas stay inside prose and do not disable wrapping", async (t) => {
  const { markdown, writes } = fixture(t);
  const source =
    "Alpha $E = mc^2$ beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau.";
  const lines = markdown(source).render(32);
  await Promise.resolve();
  assert.ok(noTransmission(lines));
  for (const line of lines) {
    assert.ok(tui.visibleWidth(line) <= 32, JSON.stringify(strip(line)));
  }
  assert.ok(lines.length > 3, "the paragraph wrapped normally");
  const cells = await renderedCells(lines, 32);
  const inked = cells.flat().filter((cell) => cell.text.codePointAt(0) === 0x10eeee);
  assert.equal(inked.length, 7);
  assert.ok(inked.every((cell) => cell.width === 1));
  assert.equal(writes.length, 1);
  assert.ok(strip(lines[0]).startsWith("Alpha "), "text before the formula is intact");
});

test("colored cards keep their background across placeholder rows", async (t) => {
  const { markdown } = fixture(t);
  const box = new tui.Box(0, 0, (line) => `\x1b[48;2;40;60;90m${line}\x1b[49m`);
  box.addChild(markdown("**Color** and $x_i$.\n\n$$\\frac{1}{2}$$", { context: { messageType: "user" } }));
  const lines = box.render(30);
  const cells = await renderedCells(lines, 30);
  assert.ok(cells.flat().every((cell) => cell.bgRGB && cell.bg === 0x283c5a));
  const inked = cells.flat().filter((cell) => cell.text.codePointAt(0) === 0x10eeee);
  assert.ok(inked.length > 0);
  assert.ok(
    inked.every((cell) => cell.bg === 0x283c5a),
    "the card shows through transparent pixels",
  );
});

test("a pending raster shows selectable text and upgrades without retransmission loops", async (t) => {
  const { markdown, state, writes } = fixture(t);
  state.ready = false;
  const component = markdown(String.raw`$$x^2$$`);
  const pending = component.render(40);
  assert.ok(noTransmission(pending));
  assert.match(pending.map(strip).join("\n"), /x²/);
  assert.equal(writes.length, 0);
  state.ready = true;
  component.invalidate();
  const ready = component.render(40);
  await Promise.resolve();
  assert.ok(ready.some((line) => PLACEHOLDER.test(line)));
  assert.equal(writes.length, 1);
  component.invalidate();
  const again = component.render(40);
  await Promise.resolve();
  assert.deepEqual(again, ready);
  assert.equal(writes.length, 1, "repainting does not retransmit");
});

test("image IDs and placeholder lines are stable across append-only streamed components", async (t) => {
  const { markdown, writes } = fixture(t);
  const first = markdown("Before $x_i$ after.", { context: { isStreaming: true } }).render(40);
  const second = markdown("Before $x_i$ after and more streamed words follow here.", {
    context: { isStreaming: true },
  }).render(40);
  await Promise.resolve();
  const placeholder = (lines) => placeholderRun(lines.map(strip).find((line) => line.includes("\u{10eeee}")) ?? "");
  assert.ok(placeholder(first).length > 0);
  assert.equal(placeholder(first), placeholder(second));
  assert.equal(writes.length, 1, "the same formula is transmitted once");
  assert.equal(new Set(imageIds(writes)).size, 1);
});

test("unsupported terminals and disabled images never emit placeholder or graphics cells", async (t) => {
  const { markdown, writes } = fixture(t, { placeholders: () => false });
  tui.setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  const lines = markdown(String.raw`$$\sqrt{x}$$`).render(40);
  await Promise.resolve();
  assert.ok(noTransmission(lines));
  assert.equal(writes.length, 0);
  assert.doesNotMatch(lines.map(strip).join("\n"), /\u{10eeee}/u);
});

test("oversized inline expressions fall back to Pi Unicode text, not broken images", async (t) => {
  const { markdown, writes } = fixture(t);
  const source = String.raw`Inline $\displaystyle\sum_{n=1}^{\infty}\frac{1}{n^2}=\frac{\pi^2}{6}$ end.`;
  const lines = markdown(source).render(80);
  await Promise.resolve();
  assert.ok(noTransmission(lines));
  assert.equal(writes.length, 0);
  assert.match(lines.map(strip).join("\n"), /∑/);
});

test("disposing the adapter deletes every transmitted image", async (t) => {
  const { markdown, adapter, writes } = fixture(t);
  markdown(String.raw`$$x^2$$`).render(40);
  await Promise.resolve();
  const id = imageIds(writes)[0];
  adapter.dispose();
  assert.ok(writes.some((text) => text.includes(`a=d,d=I,i=${id}`)));
});

test("request admission counts pending/failed formulas, not just ready images", (t) => {
  const { markdown, state, adapter } = fixture(t);
  state.ready = false;
  const component = markdown(Array.from({ length: MAX_COMPONENT_IMAGES + 50 }, (_, i) => `$x_{${i}}$`).join(" "));
  for (let render = 0; render < 2; render++) {
    state.requests.length = 0;
    adapter.invalidate();
    component.render(80);
    assert.equal(state.requests.length, MAX_COMPONENT_IMAGES);
    assert.equal(new Set(state.requests.map((request) => request.source)).size, MAX_COMPONENT_IMAGES);
    assert.ok(!state.requests.some((request) => request.source === `x_{${MAX_COMPONENT_IMAGES}}`));
  }
});

test("real assistant deltas enqueue only closed math fences and LaTeX tokens", (t) => {
  const { adapter, state } = fixture(t);
  const component = new sdk.AssistantMessageComponent(undefined, false, plainTheme, "Thinking", 1, [
    (source, context) => adapter.transform(source, context),
  ]);
  const update = (text) => {
    component.updateContent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, true);
    return component.render(60);
  };
  for (const text of [
    "```math\nx",
    "```math\nx+",
    "```math\nx+y\n",
    "```math\nx+y\n    ```",
    "$$\\frac{1}{",
    "Inline $x^",
  ]) {
    update(text);
    assert.equal(state.requests.length, 0);
  }
  assert.ok(update("```math\nx+y\n```\n\nStill streaming.").some((line) => PLACEHOLDER.test(line)));
  assert.equal(state.requests[0].source, "x+y");
  // Pi/Marked normalizes a leading tab to three spaces before tokenization.
  assert.ok(update("```math\nx+y\n\t```").some((line) => PLACEHOLDER.test(line)));
  assert.ok(update("Before $x_i$ after and more words").some((line) => PLACEHOLDER.test(line)));
});

test("inline renderLatex=false and thinking do not request image math", (t) => {
  const { markdown, state } = fixture(t);
  const source = "Literal $x^2$ and $$x^2$$";
  assert.match(
    markdown(source, { native: { renderLatex: false } })
      .render(80)
      .map(strip)
      .join(""),
    /\$x\^2\$/,
  );
  markdown("Thinking $x^2$", { context: { messageType: "assistant-thinking", isStreaming: true } }).render(80);
  assert.equal(state.requests.length, 0);
});

test("real custom and Translator cards get image math without manual opt-in", async (t) => {
  fixture(t);
  sdk.initTheme("dark", false);
  const { theme } = await import(sdkFile("modes/interactive/theme/theme.js"));
  const markdownTheme = sdk.getMarkdownTheme();
  const source = "Inline $x_i$\n\n$$\\frac{1}{2}$$";
  const record = { original: source, translated: source };
  const snapshot = JSON.stringify(record);
  const { CustomMessageComponent } = await import(sdkFile("modes/interactive/components/custom-message.js"));
  const custom = new CustomMessageComponent(
    { role: "custom", customType: "synthetic", content: source, display: true, timestamp: 0 },
    undefined,
    markdownTheme,
  );
  const card = createTranslationCard(record, { output: true }, theme, { ...tui, markdownTheme });
  for (const component of [custom, card]) {
    const lines = component.render(50);
    assert.ok(lines.some((line) => PLACEHOLDER.test(line)));
    const cells = await renderedCells(
      lines.filter((line) => line !== ""),
      50,
    );
    const inked = cells.flat().filter((cell) => cell.text.codePointAt(0) === 0x10eeee);
    assert.ok(inked.every((cell) => !cell.bgDefault));
  }
  assert.equal(JSON.stringify(record), snapshot);
});

test("inline fragments never split across rows, including glued words and nested lists", (t) => {
  const { markdown } = fixture(t);
  const glued = markdown("a".repeat(17) + "$x_i$" + "b".repeat(17)).render(18);
  assert.ok(!glued.some((line) => PLACEHOLDER.test(line)), "an unbreakable overlong run falls back intact");
  const nested = markdown("- Item\n  - Inline $E=mc^2$ keeps its complete grid.").render(24);
  assert.ok(nested.every((line) => tui.visibleWidth(line) <= 24));
  assert.ok(nested.some((line) => PLACEHOLDER.test(line)));
});
