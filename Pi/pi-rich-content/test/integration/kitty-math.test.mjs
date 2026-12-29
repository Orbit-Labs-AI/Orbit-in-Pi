import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { MAX_COMPONENT_IMAGES } from "../../src/markdown/formula-renderer.ts";
import { formulas } from "../support/formulas.mjs";
import { tui, sdk, sdkFile, plainTheme } from "../support/host.mjs";
import { wholePictures } from "../support/pictures.mjs";
import { renderedCells } from "../support/terminal.mjs";
import { createTranslationCard } from "../support/translator.mjs";

const PLACEHOLDER = /\u{10eeee}/u;
const placeholderRun = (line) => (line.match(/\u{10eeee}[\u0300-\u036f]*/gu) ?? []).join("");

const imageIds = (writes) =>
  writes.flatMap((text) => [...text.matchAll(/[?&,]i=(\d+)/g)].map((match) => Number(match[1])));
const noTransmission = (lines) => lines.every((line) => !line.includes("\x1b_G") && !line.includes("\x1b]1337;"));

test("display equations become centered placeholder cells transmitted out of band", async (t) => {
  const { markdown, writes } = formulas(t);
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
  const { markdown, writes } = formulas(t);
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
  const { markdown } = formulas(t);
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
  const { markdown, state, writes } = formulas(t);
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

test("an answer is laid out again with each picture on screen, elsewhere once with the last, or when many have come", async (t) => {
  let seen;
  const { adapter, inspect, markdown, state } = formulas(t, { visible: (component) => component === seen });
  state.ready = new Set();
  const answers = ["$a$ $b$", "$a$ $c$", "$a$ $b$ $c$"].map((source) => markdown(source));
  const many = Array.from({ length: 80 }, (_, index) => "y_{" + index + "}");
  const all = [...answers, markdown(many.map((source) => "$" + source + "$").join(" "))];
  const pictures = () =>
    Promise.all(all.map(async (component) => (await inspect(component.render(400), 400)).pictures.length));
  const come = (...sources) => {
    for (const source of sources) state.ready.add(source);
    return adapter.refreshWaiting();
  };
  assert.deepEqual(await pictures(), [0, 0, 0, 0]);
  [seen] = answers;
  assert.equal(come("a"), 1, "the other two have it as well, but wait for another");
  assert.deepEqual(await pictures(), [1, 0, 0, 0]);
  assert.equal(come("b"), 1);
  assert.equal(come("c"), 2);
  assert.deepEqual(await pictures(), [2, 2, 3, 0]);
  assert.equal(come(...many.slice(0, 63)), 0);
  assert.equal(come(many[63]), 1);
  assert.deepEqual(await pictures(), [2, 2, 3, 64]);
  assert.equal(adapter.refreshWaiting(), 0);
  adapter.invalidate();
  state.requests.length = 0;
  adapter.refreshWaiting();
  assert.deepEqual(state.requests, [], "after a new theme nobody asks for pictures in the old color");
});

test("image IDs and placeholder lines are stable across append-only streamed components", async (t) => {
  const { markdown, writes } = formulas(t);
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
  const { markdown, writes } = formulas(t, { placeholders: () => false });
  tui.setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  const lines = markdown(String.raw`$$\sqrt{x}$$`).render(40);
  await Promise.resolve();
  assert.ok(noTransmission(lines));
  assert.equal(writes.length, 0);
  assert.doesNotMatch(lines.map(strip).join("\n"), /\u{10eeee}/u);
});

test("a formula is typeset once for a paragraph, a list, a table and any width it fits", async (t) => {
  const { markdown, state, writes } = formulas(t);
  const source = "Text $a+b$.\n\n- item $a+b$\n\n| $a+b$ |\n|---|\n| $a+b$ |\n\n$$c+d$$";
  for (const width of [80, 50, 30]) markdown(source).render(width);
  await Promise.resolve();
  assert.deepEqual(
    state.requests.map((request) => request.source),
    ["a+b", "c+d"],
  );
  assert.equal(writes.length, 2);
  const long = "$$" + "a+".repeat(30) + "b$$";
  const lines = markdown(long).render(60);
  await Promise.resolve();
  const [{ columns, rows }] = wholePictures(lines, writes);
  assert.deepEqual({ columns, rows }, { columns: 60, rows: 1 }, "one too wide for its place is made to fit");
  const sent = writes.length;
  assert.deepEqual(markdown(long).render(60), lines);
  await Promise.resolve();
  assert.equal(writes.length, sent, "and stays that picture");
});

const equation = (body) => `$$\\begin{equation}${body}\\end{equation}$$`;
const numbersOf = ({ pictures }) => pictures.map(({ number }) => number);

for (const layout of [true, false])
  test(`equations are numbered one after the other wherever they stand${layout ? "" : ", in Pi's own layout too"}`, async (t) => {
    const { show } = formulas(t, { layout: () => layout });
    const answer = [
      "$$\\begin{align}a&=b\\\\c&=d\\end{align}$$",
      "and $$x$$ and $\\begin{equation}y\\end{equation}$ in a text",
      `- a list\n\n  ${equation("l")}`,
      `> ${equation("q")}`,
      "| a | b |\n|---|---|\n| $\\begin{equation}t\\end{equation}$ | $\\begin{equation}u\\end{equation}$ |",
      "```math\n\\begin{gather}f\\\\g\\end{gather}\n```",
      `<div>\n${equation("h")}\n</div>`,
      `<p>${equation("p")}</p><p>${equation("p")}</p>`,
      `- <div>${equation("p")}</div>`,
      equation("z"),
    ].join("\n\n");
    for (const width of [80, 60])
      assert.deepEqual(numbersOf(await show(answer, width)), [1, undefined, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14]);
  });

test("a tag or a number stands at the edge of its line, however large the cells are", async (t) => {
  const { adapter, show, state } = formulas(t);
  for (const widthPx of [9, 21, 28, 40]) {
    tui.setCellDimensions({ widthPx, heightPx: 2 * widthPx });
    adapter.invalidate();
    state.requests.length = 0;
    const { pictures, rows } = await show(`$$x\\tag{1}$$\n\n${equation("y")}`, 60);
    assert.deepEqual(
      pictures.map(({ columns }) => columns),
      [60, 60],
      rows.join("\n"),
    );
    assert.equal(state.requests.length, 2, "each is asked for once, for the room it has");
  }
});

test("equal equations have numbers of their own, also while the answer still comes in", async (t) => {
  const { inspect, markdown } = formulas(t);
  const html = `<div>\n${equation("h")}\n</div>`;
  const quote = `> ${equation("q")}`;
  const parts = [equation("a"), equation("a"), quote, html, "Text.", quote, html, equation("a"), "End."];
  const component = markdown(parts[0], { context: { isStreaming: true } });
  for (let count = 1; count <= parts.length; count++) {
    component.setText(parts.slice(0, count).join("\n\n"));
    const equations = parts.slice(0, count).filter((part) => part.includes("equation"));
    assert.deepEqual(
      numbersOf(await inspect(component.render(60), 60)),
      equations.map((_, index) => index + 1),
      `${count} blocks`,
    );
  }
});

test("the text after a formula has the color of its quote again", async (t) => {
  const { markdown } = formulas(t);
  const cells = (await renderedCells(markdown("> one $x$ two").render(40), 40)).flat();
  const colorOf = (letter) => cells.find((cell) => cell.text === letter).fg;
  assert.equal(colorOf("w"), colorOf("e"));
});

test("disposing the adapter deletes every transmitted image", async (t) => {
  const { markdown, adapter, writes } = formulas(t);
  markdown(String.raw`$$x^2$$`).render(40);
  await Promise.resolve();
  const id = imageIds(writes)[0];
  adapter.dispose();
  assert.ok(writes.some((text) => text.includes(`a=d,d=I,i=${id}`)));
});

test("request admission counts pending/failed formulas, not just ready images", (t) => {
  const { markdown, state, adapter } = formulas(t);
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
  const { adapter, state } = formulas(t);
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
  const { markdown, state } = formulas(t);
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
  formulas(t);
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

test("inline formulas keep their grid in nested lists", (t) => {
  const { markdown } = formulas(t);
  const nested = markdown("- Item\n  - Inline $E=mc^2$ keeps its complete grid.").render(24);
  assert.ok(nested.every((line) => tui.visibleWidth(line) <= 24));
  assert.ok(nested.some((line) => PLACEHOLDER.test(line)));
});
