import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters as strip } from "node:util";
import { sample } from "../../src/app/demo.ts";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { literalLines } from "../../src/markdown/layout.ts";
import { tui, piVersion, plainTheme, styledTheme, sdkFile } from "../support/host.mjs";

function fixture(t) {
  const old = tui.getCapabilities();
  tui.setCapabilities({ images: null, hyperlinks: false, trueColor: true });
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    foreground: () => "#fff",
    resolveLink: (href) => pathToFileURL(join("/synthetic-project", decodeURIComponent(href))).href,
    math: () => assert.fail("No image requests expected"),
    warn: () => assert.fail("Unexpected native fallback"),
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(old);
  });
  return {
    adapter,
    markdown: (source, options = {}) => new tui.Markdown(source, 0, 0, styledTheme, undefined, options),
  };
}
const plain = (lines) => lines.map((line) => strip(line).trimEnd());

test("heading hierarchy remains visually distinct across all six levels", (t) => {
  const { markdown } = fixture(t);
  const lines = plain(markdown("# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six").render(48));
  assert.ok(lines.includes("═".repeat(48)));
  assert.ok(lines.includes("─".repeat(48)));
  for (const expected of ["One", "Two", "▌ Three", "  ▸ Four", "    · Five", "      › Six"])
    assert.ok(lines.includes(expected), expected);
});

test("literal wrapping preserves indentation, repeated spaces, CJK, and ANSI styles", () => {
  const line = '\x1b[32m    let  x = "中文🙂";\x1b[39m';
  for (const width of [20, 10, 4, 2]) {
    const result = literalLines(tui, line, width);
    assert.equal(result.map(strip).join(""), strip(line));
    assert.ok(result.every((value) => tui.visibleWidth(value) <= width));
  }
});

test("a long line wraps in one pass, and each row opens only the styles it starts in", () => {
  const token = '\x1b[38;2;1;2;3m"key"\x1b[39m:\x1b[38;2;4;5;6m12\x1b[39m,';
  const line = token.repeat(20_000);
  const started = performance.now();
  const rows = literalLines(tui, line, 96);
  assert.ok(performance.now() - started < 2000);
  assert.equal(rows.map(strip).join(""), strip(line));
  assert.ok(
    Math.max(...rows.map((row) => row.length)) < ((2 * 96) / 9) * token.length,
    "no row repeats the styles before it",
  );

  const link = "\x1b]8;;https://example.com\x1b\\",
    end = "\x1b]8;;\x1b\\";
  assert.deepEqual(literalLines(tui, `a\x1b[1;31mbcd\x1b[22m${link}efg${end}h`, 3), [
    "a\x1b[1;31mbc\x1b[0m",
    `\x1b[1;31md\x1b[22m${link}ef${end}\x1b[0m`,
    `\x1b[31m${link}g${end}h\x1b[0m`,
  ]);
});

test("code panels preserve continued whitespace rather than prose-wrapping it away", (t) => {
  const { markdown } = fixture(t);
  const source = "    return alpha  + beta;";
  const lines = plain(markdown("```js\n" + source + "\n```").render(14));
  assert.ok(lines[0].startsWith("╭"));
  assert.ok(lines.at(-1).startsWith("╰"));
  assert.equal(
    lines
      .slice(1, -1)
      .map((line) => line.slice(2, -2))
      .join("")
      .trimEnd(),
    source,
  );
  assert.ok(lines.every((line) => tui.visibleWidth(line) === 14));
});

test("nested numbered lists align with the parent text even for three-digit markers", (t) => {
  const { markdown } = fixture(t);
  const source = "100. Parent\n     - Child\n       - Grandchild\n101. Next";
  const output = plain(markdown(source).render(64)).join("\n");
  assert.match(output, /^100\. Parent$/m);
  assert.match(output, /^ {5}◦ Child$/m);
  assert.match(output, /^ {7}▪ Grandchild$/m);
  assert.match(output, /^101\. Next$/m);
  const preserved = plain(markdown("7) Seven\n9) Nine", { preserveOrderedListMarkers: true }).render(40)).join("\n");
  assert.match(preserved, /^7\) Seven$/m);
  assert.match(preserved, /^9\) Nine$/m);
});

test("tables have closed borders, wrapped cells, alignment, and a readable narrow fallback", (t) => {
  const { markdown } = fixture(t);
  const source = "| Name | Count | City |\n| :-- | --: | :--: |\n| A long value | 42 | 中文 |";
  const component = markdown(source);
  const wide = plain(component.render(48));
  assert.match(wide[0], /^╭.*┬.*╮$/);
  assert.match(wide.at(-1), /^╰.*┴.*╯$/);
  assert.ok(wide.some((line) => /│\s+42 │/.test(line)));
  for (const width of [22, 14, 8]) {
    const lines = plain(component.render(width));
    assert.ok(lines.every((line) => tui.visibleWidth(line) <= width));
    assert.match(lines.join(""), /中文/);
  }
  const narrow = plain(component.render(14)).join("\n");
  assert.match(narrow, /Name:/);
  assert.match(narrow, /Count: 42/);
  assert.match(narrow, /City: 中文/);
  assert.match(plain(markdown("| Name | Value |\n| --- | --- |").render(8)).join("\n"), /Name:/);
});

test("a short table cell with a hard break keeps both lines within aligned borders", (t) => {
  const { markdown } = fixture(t);
  const rows = plain(markdown("| a | b |\n|---|---|\n| line1<br>line2 | ok |").render(40));
  assert.ok(rows.every((row) => !/[\r\n]/.test(row) && tui.visibleWidth(row) === tui.visibleWidth(rows[0])));
  assert.match(rows[3], /│ line1 +│ ok +│/);
  assert.match(rows[4], /│ line2 +│ +│/);
  assert.equal(rows[3].indexOf("│", 1), rows[4].indexOf("│", 1));
});

test("links use OSC 8 when available, encode local paths, and reject executable schemes", (t) => {
  const { markdown } = fixture(t);
  tui.setCapabilities({ images: null, hyperlinks: true, trueColor: true });
  const output = markdown("[Web](https://pi.dev) and [File](<notes/my file.md>) and [Unsafe](javascript:alert%281%29)")
    .render(100)
    .join("\n");
  assert.match(output, /\x1b\]8;;https:\/\/pi.dev\x1b/);
  assert.match(output, /\x1b\]8;;file:\/\/\/synthetic-project\/notes\/my%20file.md/);
  assert.doesNotMatch(output, /\x1b\]8;;javascript:/);
  assert.match(strip(output), /Unsafe \(unsupported link\)/);
  tui.setCapabilities({ images: null, hyperlinks: false, trueColor: true });
  assert.equal(
    plain(markdown("<https://pi.dev>").render(80)).join(""),
    "https://pi.dev",
    "autolinks must not print a duplicate normalized URL",
  );
});

test("standalone and inline images retain alt text and references without fetching or dumping base64", (t) => {
  const { markdown } = fixture(t);
  const source = "![Diagram](https://example.test/p.png)\n\nInline ![Icon](icon.png).";
  const output = plain(markdown(source).render(80)).join("\n");
  assert.match(output, /Image · reference/);
  assert.match(output, /▧ Diagram \(https:\/\/example.test\/p.png\)/);
  assert.match(output, /Inline ▧ Icon/);
  const demo = plain(markdown(sample("overview")).render(80)).join("\n");
  assert.match(demo, /embedded image/);
  assert.doesNotMatch(demo, /iVBOR|data:image/);
});

test("Pi native Unicode Mermaid diagrams survive and unsupported diagrams retain literal source", async (t) => {
  const { adapter } = fixture(t);
  const { createMermaidMarkdownTransformer } = await import(sdkFile("modes/interactive/components/mermaid.js").href);
  const nativeMermaid = createMermaidMarkdownTransformer({ getMode: () => "streaming" });
  const source = "```mermaid\nflowchart LR\n A[Start] --> B[End]\n```";
  const component = new tui.Markdown(source, 0, 0, plainTheme, undefined, {
    transform(value, availableWidth) {
      const context = { messageType: "assistant", isStreaming: false, availableWidth };
      return adapter.transform(nativeMermaid(value, context), context);
    },
  });
  const output = plain(component.render(80)).join("\n");
  assert.match(output, /Start/);
  assert.match(output, /End/);
  assert.doesNotMatch(output, /flowchart|-->/);
  assert.equal(component.text, source);
  const unsupported = new tui.Markdown("```mermaid\nnot-a-real-diagram\n```", 0, 0, plainTheme);
  assert.match(plain(unsupported.render(60)).join("\n"), /Mermaid · source/);
  assert.match(plain(unsupported.render(60)).join("\n"), /not-a-real-diagram/);
});
