import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { typeset, typesetCells } from "../../src/pictures/math-worker.mjs";
import { tui, piVersion, styledTheme } from "../support/host.mjs";

const PLACEHOLDER = String.fromCodePoint(0x10eeee);
const context = { messageType: "assistant", isStreaming: false, availableWidth: 80 };

function countingTui() {
  const counts = { visibleWidth: 0 };
  return {
    counts,
    host: {
      ...tui,
      visibleWidth: (text) => {
        counts.visibleWidth++;
        return tui.visibleWidth(text);
      },
    },
  };
}

function capabilities(t, images) {
  const oldCaps = tui.getCapabilities();
  const oldCell = tui.getCellDimensions();
  tui.setCapabilities({ images, trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  t.after(() => {
    tui.setCapabilities(oldCaps);
    tui.setCellDimensions(oldCell);
  });
}

const answer = (index) =>
  [
    `## 答案 ${index}`,
    "",
    "中文**加粗**和 `code`，公式 $a^2+b^2$。",
    "",
    "| a | b |",
    "|---|---|",
    `| ${index} | 二 |`,
    "",
    "```ts",
    `const value = ${index};`,
    "```",
    "",
    "$$\\frac{1}{2}$$",
  ].join("\n");

test("an unchanged component returns its identical rows without measuring them again", (t) => {
  capabilities(t, "kitty");
  const { counts, host } = countingTui();
  const adapter = installAdapter(host, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => false,
    foreground: () => "#ffffff",
    math: (request) => typeset(request),
    warn: () => {},
    frames: () => "open",
  });
  t.after(() => adapter.dispose());
  const components = Array.from(
    { length: 30 },
    (_, index) =>
      new tui.Markdown(answer(index), 1, 0, styledTheme, undefined, {
        transform: (value) => adapter.transform(value, context),
      }),
  );
  const boxed = new tui.Markdown(
    answer(99),
    1,
    0,
    styledTheme,
    { bgColor: (text) => `\x1b[48;2;20;30;40m${text}\x1b[49m` },
    { transform: (value) => adapter.transform(value, context) },
  );
  components.push(boxed);
  const first = components.map((component) => component.render(80));
  assert.ok(
    first.some((rows) => rows.some((row) => row.includes("\x1b_G"))),
    "display math uses native image rows",
  );
  counts.visibleWidth = 0;
  const second = components.map((component) => component.render(80));
  second.forEach((rows, index) => assert.equal(rows, first[index], `component ${index} returned a new array`));
  assert.equal(counts.visibleWidth, 0);
});

test("a finished formula repaints only the components that were waiting for it", (t) => {
  capabilities(t, "kitty");
  let ready = false;
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#dddddd",
    math: (request) => (ready ? typesetCells({ ...request, ...request.cells }) : undefined),
    sequence: () => {},
    warn: () => {},
    frames: () => "open",
  });
  t.after(() => adapter.dispose());
  const markdown = (source) =>
    new tui.Markdown(source, 0, 0, styledTheme, undefined, { transform: (value) => adapter.transform(value, context) });
  const plain = Array.from({ length: 20 }, (_, index) => markdown(`Answer ${index} with **bold** text.`));
  const formula = markdown("Energy $E=mc^2$ here.\n\n$$\\int_0^1 x\\,dx$$");
  const all = [...plain, formula];
  const before = all.map((component) => component.render(60));
  assert.equal(
    before.at(-1).some((row) => row.includes(PLACEHOLDER)),
    false,
  );
  ready = true;
  assert.equal(adapter.refreshWaiting(), 1);
  const after = all.map((component) => component.render(60));
  plain.forEach((_, index) => assert.equal(after[index], before[index], `plain answer ${index} was repainted`));
  assert.notEqual(after.at(-1), before.at(-1));
  assert.ok(after.at(-1).some((row) => row.includes(PLACEHOLDER)));
  assert.equal(adapter.refreshWaiting(), 0, "a finished component is no longer waiting");
  assert.match(strip(after[0].join("\n")), /Answer 0 with bold text/);
});
