import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { sample } from "../../src/app/demo.ts";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typeset } from "../../src/pictures/math-typeset.mjs";
import { tui, piVersion, plainTheme, styledTheme } from "../support/host.mjs";
import { renderedCells } from "../support/terminal.mjs";

const isImage = (line) => /\x1b_G|\x1b\]1337;/.test(line);
const image = typeset({ source: String.raw`\frac{1}{2}`, foreground: "#ffffff", emPx: 16 });
const text = (lines) => lines.map((line) => strip(line).trimEnd()).join("\n");

function fixture(t, overrides = {}) {
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: null, trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 8, heightPx: 16 });
  const state = { enabled: true, images: true, requests: [], warning: 0 };
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => state.enabled,
    images: () => state.images,
    // Exercise native image rows regardless of inherited Ghostty/Kitty metadata.
    // Placeholder rendering has separate coverage in kitty-*.test.mjs.
    placeholders: () => false,
    foreground: () => "#ffffff",
    math: (request) => {
      state.requests.push(request);
      return image;
    },
    warn: () => state.warning++,
    ...overrides,
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(oldCaps);
  });
  const markdown = (source, options = {}) => {
    const context = { messageType: "assistant", isStreaming: false, availableWidth: 80, ...options.context };
    return new tui.Markdown(source, options.padding ?? 0, 0, options.theme ?? plainTheme, options.style, {
      ...options.native,
      transform: (value) => adapter.transform(value, context),
    });
  };
  return { state, adapter, markdown };
}

test("all heading levels render without source markers, preserving ANSI styling", (t) => {
  const { markdown } = fixture(t);
  const rendered = markdown(Array.from({ length: 6 }, (_, i) => "#".repeat(i + 1) + ` Title ${i + 1}`).join("\n\n"), {
    theme: styledTheme,
  }).render(60);
  assert.doesNotMatch(text(rendered), /^#/m);
  for (let i = 1; i <= 6; i++) assert.match(text(rendered), new RegExp(`Title ${i}`));
  assert.ok(rendered.some((line) => line.includes("\x1b[34m")));
});

test("nested lists, numbering, tasks, emphasis, links, and quotes retain their semantics", (t) => {
  const { markdown } = fixture(t);
  const output = text(
    markdown("- **First**\n  - Nested\n- [x] Done\n\n7. Seven\n8. Eight\n\n> A [link](https://pi.dev)").render(70),
  );
  assert.match(output, /^• First/m);
  assert.match(output, /^ {2}◦ Nested/m);
  assert.match(output, /^☑ Done/m);
  assert.match(output, /7\. Seven/);
  assert.match(output, /8\. Eight/);
  assert.match(output, /│ A link \(https:\/\/pi.dev\)/);
});

test("code fences become labeled rules; highlighting and literal content survive", (t) => {
  const { markdown } = fixture(t);
  const source = '```typescript\nconst x = "$x^2$";\n## literal heading\n\\frac{1}{2}\n\n// last line\n```';
  const output = markdown(source, { theme: styledTheme }).render(70);
  assert.doesNotMatch(text(output), /```/);
  assert.match(text(output), /─ typescript/);
  assert.match(text(output), /const x = "\$x\^2\$";/);
  assert.match(text(output), /## literal heading/);
  assert.match(text(output), /\\frac\{1\}\{2\}/);
  assert.ok(output.some((line) => line.includes("\x1b[32m")));
});

test("literal backticks inside longer fences are not removed", (t) => {
  const { markdown } = fixture(t);
  const lines = markdown("````text\n```js\nhi\n```\n````").render(50).map(strip);
  assert.deepEqual(
    lines.slice(1, -1).map((line) => line.slice(2, -2).trimEnd()),
    ["```js", "hi", "```"],
  );
});

test("inline formulas render as text, but inline/fenced code and currency stay literal", (t) => {
  const { markdown, state } = fixture(t);
  const output = text(
    markdown(String.raw`Inline $x^2 + \alpha$ and \(E=mc^2\). Code: ` + "`$x^2$`" + "\n\nPrices: $5 and $10.").render(
      100,
    ),
  );
  assert.match(output, /x² \+ α/);
  assert.match(output, /E = mc²/);
  assert.match(output, /Code: \$x\^2\$/);
  assert.match(output, /Prices: \$5 and \$10/);
  assert.equal(state.requests.length, 0);
});

test("unsupported and incomplete LaTeX is preserved rather than corrupted", (t) => {
  const { markdown } = fixture(t);
  for (const raw of [String.raw`$\notARealCommand{x}$`, String.raw`\[\frac{1}{`, String.raw`$$\alpha +`]) {
    assert.equal(text(markdown(raw).render(80)), raw);
  }
});

test("top-level display math becomes a real multi-row Kitty image without changing source", (t) => {
  const { markdown, state } = fixture(t);
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const source = String.raw`$$\frac{1}{2}$$`;
  const component = markdown(source, { padding: 1 });
  const lines = component.render(80);
  assert.ok(isImage(lines[0]));
  assert.ok(lines.length >= 2);
  assert.ok(
    lines.slice(1).every((line) => line === ""),
    "image reservation rows must be exactly empty",
  );
  assert.match(lines[0], /^ +\x1b_G/);
  assert.doesNotMatch(lines.join("\n"), /[─╭╰]/);
  assert.equal(component.text, source);
  assert.equal(state.requests[0].source, String.raw`\frac{1}{2}`);
  assert.deepEqual(component.render(80), lines, "cached rendering is stable");
  assert.equal(state.warning, 0);
});

test("real raster-cache defensive copies reuse the same native block image ID", async (t) => {
  let adapter;
  const cache = new MathCache(() => adapter?.refreshWaiting());
  t.after(() => cache.dispose());
  const { markdown, adapter: installed } = fixture(t, {
    placeholders: () => false,
    math: (request) => cache.get(request),
  });
  adapter = installed;
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const component = markdown(String.raw`$$\\frac{1}{2}$$`);
  component.render(80);
  for (let attempt = 0; attempt < 150 && !cache.status().completed; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(cache.status().completed, 1);
  const first = component.render(80);
  assert.ok(first.some(isImage));
  for (let render = 0; render < 10; render++) assert.deepEqual(component.render(80), first);
});

test("iTerm2 image rows remain empty before the final image anchor", (t) => {
  const { markdown } = fixture(t);
  tui.setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: false });
  const lines = markdown(String.raw`\[\frac{1}{2}\]`).render(80);
  assert.ok(isImage(lines.at(-1)));
  assert.ok(lines.length >= 2);
  assert.ok(
    lines.slice(0, -1).every((line) => line === ""),
    "rows before the iTerm2 anchor remain exactly empty",
  );
  assert.doesNotMatch(lines.join("\n"), /Equation · /);
});

test("pending rasterization uses Unicode and updates when the image becomes ready", (t) => {
  let ready = false;
  const { markdown, adapter } = fixture(t, { math: () => (ready ? image : "waiting") });
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const component = markdown(String.raw`$$\frac{1}{2}$$`);
  const pending = component.render(80).map(strip);
  assert.doesNotMatch(pending.join("\n"), /Equation · text|[╭╰│]/);
  assert.deepEqual(
    pending.map((line) => line.trim()),
    ["1", "───", "2"],
  );
  ready = true;
  assert.equal(adapter.refreshWaiting(), 1);
  assert.ok(component.render(80).some(isImage));
});

test("non-placeholder backends keep nested and thinking math as text, but render closed streaming blocks", async (t) => {
  const { markdown, state } = fixture(t);
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  for (const component of [
    markdown(String.raw`$$\frac{1}{2}$$`, { context: { messageType: "assistant-thinking" } }),
    markdown("> $$\\frac{1}{2}$$"),
    markdown("- Item\n\n  $$\\frac{1}{2}$$"),
  ])
    assert.ok(!component.render(80).some(isImage));
  assert.equal(state.requests.length, 0);
  assert.ok(
    markdown(String.raw`$$\frac{1}{2}$$`, { context: { isStreaming: true } })
      .render(80)
      .some(isImage),
  );
  assert.ok(new tui.Markdown(String.raw`$$\frac{1}{2}$$`, 0, 0, plainTheme).render(80).some(isImage));
  state.requests.length = 0;
  state.images = false;
  await Promise.resolve();
  assert.ok(
    !markdown(String.raw`$$\frac{1}{2}$$`)
      .render(80)
      .some(isImage),
  );
  assert.equal(state.requests.length, 0);
});

test("the native renderLatex=false option is respected", (t) => {
  const { markdown, state } = fixture(t);
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  assert.equal(text(markdown("$$x^2$$", { native: { renderLatex: false } }).render(80)), "$$x^2$$");
  assert.equal(state.requests.length, 0);
});

test("wide characters, long lines, tables, and narrow terminal resizing stay within width", (t) => {
  const { markdown } = fixture(t);
  const component = markdown(sample("overview") + "\n\n```text\n" + "中文🙂".repeat(40) + "\n```", {
    padding: 1,
    theme: styledTheme,
  });
  for (const width of [120, 80, 40, 20, 8, 4, 3]) {
    const lines = component.render(width);
    assert.ok(
      lines.every((line) => !line.includes("\n")),
      `embedded newline at width ${width}`,
    );
    assert.ok(
      lines.every((line) => tui.visibleWidth(line) <= width),
      `overflow at width ${width}`,
    );
  }
});

test("host transformers still run, preserving source and source markers in actual code", (t) => {
  const { adapter } = fixture(t);
  let calls = 0;
  const component = new tui.Markdown("### original", 0, 0, plainTheme, undefined, {
    transform(source, availableWidth) {
      calls++;
      return adapter.transform(source.replace("original", "transformed"), {
        messageType: "assistant",
        isStreaming: false,
        availableWidth,
      });
    },
  });
  assert.equal(text(component.render(70)), "▌ transformed");
  assert.equal(component.text, "### original");
  assert.equal(calls, 1);
});

test("on/off toggles invalidate private placeholders and restore native code fences", (t) => {
  const { markdown, state, adapter } = fixture(t);
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const component = markdown("$$x^2$$\n\n```js\n1\n```");
  assert.ok(component.render(80).some(isImage));
  state.enabled = false;
  adapter.invalidate();
  const output = text(component.render(80));
  assert.doesNotMatch(output, /[\ue000-\uf8ff]/);
  assert.match(output, /x²/);
  assert.match(output, /```js/);
  state.enabled = true;
  adapter.invalidate();
  assert.ok(component.render(80).some(isImage));
});

test("shutdown restores prototypes and clears cached placeholders across reload", (t) => {
  const originalRender = tui.Markdown.prototype.render;
  const originalToken = tui.Markdown.prototype.renderToken;
  const originalInline = tui.Markdown.prototype.renderInlineTokens;
  const { markdown, adapter } = fixture(t);
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const component = markdown("$$x^2$$");
  component.render(80);
  adapter.dispose();
  adapter.dispose();
  assert.equal(tui.Markdown.prototype.render, originalRender);
  assert.equal(tui.Markdown.prototype.renderToken, originalToken);
  assert.equal(tui.Markdown.prototype.renderInlineTokens, originalInline);
  assert.equal(text(component.render(80)), "x²");
});

test("off mode preserves native render caches after its one-time transition", (t) => {
  const { markdown, state, adapter } = fixture(t);
  let highlights = 0;
  const component = markdown("```js\n1\n```", {
    theme: {
      ...plainTheme,
      highlightCode: (code) => {
        highlights++;
        return [code];
      },
    },
  });
  component.render(80);
  state.enabled = false;
  adapter.invalidate();
  component.render(80);
  const afterTransition = highlights;
  for (let i = 0; i < 10; i++) component.render(80);
  assert.equal(highlights, afterTransition);
});

test("wide-glyph math fallbacks fit after image placeholder substitution", (t) => {
  const { markdown } = fixture(t, { math: () => undefined });
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const component = markdown("$$中$$", { padding: 1 });
  for (const width of [80, 10, 8, 4, 3, 2, 1]) {
    assert.ok(
      component.render(width).every((line) => tui.visibleWidth(line) <= width),
      `overflow at ${width}`,
    );
  }
});

test("markers cannot collide with text introduced by a later transformer", (t) => {
  const { adapter } = fixture(t);
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const component = new tui.Markdown("$$x^2$$", 0, 0, plainTheme, undefined, {
    transform: (source, availableWidth) =>
      adapter.transform(source, {
        messageType: "assistant",
        isStreaming: false,
        availableWidth,
      }) + "\n\n\ue000",
  });
  const lines = component.render(80);
  assert.equal(lines.filter(isImage).length, 1);
  assert.ok(lines.some((line) => strip(line).trim() === "\ue000"));
});

test("display equations center a whole structure without frames, preserving geometry on resize", async (t) => {
  const { markdown, state } = fixture(t);
  const source = String.raw`$$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$$`;
  const expected = ["          ┌────────", "     −b ± √b² − 4ac", "x = ────────────────", "           2a"];
  const component = markdown(source, { padding: 1 });
  for (const width of [80, 40, 22, 80]) {
    const lines = component.render(width);
    const left = 1 + Math.floor((width - 2 - 20) / 2);
    assert.deepEqual(
      lines.map((line) => strip(line).trimEnd()),
      expected.map((line) => " ".repeat(left) + line),
    );
    const cells = await renderedCells(lines, width);
    assert.deepEqual(
      cells.map((row) =>
        row
          .map((cell) => cell.text || " ")
          .join("")
          .trimEnd(),
      ),
      expected.map((line) => " ".repeat(left) + line),
    );
    assert.equal(component.text, source);
  }
  assert.equal(state.requests.length, 0, "Apple Terminal-style capabilities must not enqueue images");
});

test("wide equations switch to labeled linear math, then recover two-dimensional geometry", (t) => {
  const { markdown } = fixture(t);
  const component = markdown(String.raw`$$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$$`);
  assert.match(text(component.render(80)), /┌────────/);
  const intermediate = component.render(19);
  assert.doesNotMatch(text(intermediate), /Equation/);
  assert.match(text(intermediate), /√\(b²-4ac\)/, "a fitting native structure is preferable to wrapped linear math");
  const narrow = component.render(15);
  assert.match(text(narrow), /Equation/);
  assert.doesNotMatch(text(narrow), /┌────────/);
  assert.ok(narrow.every((line) => tui.visibleWidth(line) <= 15));
  assert.match(text(component.render(80)), /┌────────/);
});

test("new text math preserves default foreground/emphasis and local math-code semantics", async (t) => {
  const { markdown } = fixture(t);
  const style = { color: (value) => `\x1b[38;2;12;34;56m${value}\x1b[39m`, bold: true };
  const rows = await renderedCells(markdown("```math\n\\sqrt{x}\n```", { style, theme: styledTheme }).render(40), 40);
  const ink = rows.flat().filter((cell) => cell.text.trim());
  assert.ok(ink.length > 0);
  assert.ok(ink.every((cell) => cell.fgRGB && cell.fg === 0x0c2238 && cell.bold));
  assert.equal(text(markdown("```math\n\\sqrt{x}\n```").render(40)), text(markdown("$$\\sqrt{x}$$").render(40)));
  for (const lang of ["tex", "latex"])
    assert.match(text(markdown("```" + lang + "\n\\sqrt{x}\n```").render(40)), /\\sqrt\{x\}/);
});

test("streaming/thinking avoid new layout parsing and completed source upgrades without rewriting it", (t) => {
  const { markdown, adapter } = fixture(t);
  const source = String.raw`$$\sqrt{x}$$`;
  const context = { messageType: "assistant", isStreaming: true, availableWidth: 40 };
  const component = new tui.Markdown(source, 0, 0, plainTheme, undefined, {
    transform: (value) => adapter.transform(value, context),
  });
  assert.doesNotMatch(text(component.render(40)), /┌/);
  context.isStreaming = false;
  adapter.invalidate();
  assert.match(text(component.render(40)), /┌─/);
  assert.equal(component.text, source);
  assert.doesNotMatch(text(markdown(source, { context: { messageType: "assistant-thinking" } }).render(40)), /┌/);
});

test("unsupported notation retains source, and the formula gallery remains bounded and reload-safe", (t) => {
  const { markdown, state, adapter } = fixture(t);
  const source = String.raw`$$\notARealCommand{x}$$`;
  const output = text(markdown(source).render(80));
  assert.match(output, /Equation · source/);
  assert.match(output, /\\notARealCommand\{x\}/);
  const gallery = markdown(sample("math"), { padding: 1 });
  for (const width of [80, 40, 17, 8, 3, 1, 80]) {
    assert.ok(
      gallery.render(width).every((line) => tui.visibleWidth(line) <= width),
      `width ${width}`,
    );
  }
  assert.doesNotMatch(text(gallery.render(80)), /Equation · (?:source|compact)|\$\$|\\begin/);
  assert.equal(gallery.text, sample("math"));
  state.enabled = false;
  adapter.invalidate();
  assert.doesNotMatch(text(markdown(String.raw`$$\sqrt{x}$$`).render(80)), /┌/);
  state.enabled = true;
  adapter.invalidate();
  assert.match(text(markdown(String.raw`$$\sqrt{x}$$`).render(80)), /┌/);
  assert.equal(state.warning, 0);
});

test("unsupported display breaks retain native rows and hidden row sizes retain original source", (t) => {
  const { markdown } = fixture(t);
  assert.deepEqual(
    markdown(String.raw`$$1\\2$$`)
      .render(80)
      .map((line) => strip(line).trim()),
    ["1", "2"],
  );
  const source = String.raw`\begin{matrix}1\TextOrMath{}{\\}[4ex]2\end{matrix}`;
  const component = markdown("$$" + source + "$$");
  const output = text(component.render(100));
  assert.match(output, /Equation · source/);
  assert.ok(output.includes(source));
  assert.equal(component.text, "$$" + source + "$$");
});

if (piVersion !== "1.3.0") {
  test("Pi 1.4.0 native CJK emphasis composes with label recovery without changing source", (t) => {
    const { markdown } = fixture(t);
    for (const source of ["中文**加粗**中文", "**说明：**正文", "**说明： **正文"]) {
      const component = markdown(source, { theme: styledTheme });
      const rows = component.render(60);
      assert.ok(
        rows.some((line) => line.includes("\x1b[1m")),
        source,
      );
      assert.equal(text(rows).trim(), source.replaceAll("**", ""));
      assert.equal(component.text, source);
    }
  });

  test("Pi 1.4.0 unclosed display math cannot swallow a subsequent table", (t) => {
    const { markdown, state } = fixture(t);
    const source = "$$\\frac{1}{2}\n\n| Header | Value |\n| --- | --- |\n| kept | 42 |";
    const component = markdown(source, { context: { isStreaming: true } });
    const output = text(component.render(60));
    assert.match(output, /Header/);
    assert.match(output, /kept/);
    assert.match(output, /42/);
    assert.match(output, /╭─.*┬─.*╮/);
    assert.equal(state.requests.length, 0, "incomplete math never queues an image");
    assert.equal(component.text, source);
  });
}

test("compatible APIs work regardless of version labels; duplicate adapters still fail closed", async () => {
  const { HOST_VERSION_LABELS } = await import("../support/host-versions.mjs");
  const options = { enabled: () => true, images: () => false, foreground: () => "#ffffff", math() {}, warn() {} };
  const original = tui.Markdown.prototype.render;
  for (const version of [...HOST_VERSION_LABELS, "", "unknown"]) {
    const adapter = installAdapter(tui, version, options);
    try {
      const component = new tui.Markdown("## Future host", 0, 0, styledTheme);
      assert.match(text(component.render(60)), /Future host/);
      assert.notEqual(tui.Markdown.prototype.render, original);
      assert.throws(() => installAdapter(tui, version, options), /Another renderer/);
    } finally {
      adapter.dispose();
    }
    assert.equal(tui.Markdown.prototype.render, original);
  }
});

test("runtime renderer errors warn once and preserve native output and source", (t) => {
  const source = "```mermaid\ngraph TD; A-->B;\n```";
  const native = text(new tui.Markdown(source, 0, 0, plainTheme).render(60));
  const { markdown, state } = fixture(t, {
    visual() {
      throw new Error("Synthetic API conflict");
    },
  });
  const component = markdown(source);
  for (let i = 0; i < 2; i++) {
    component.invalidate();
    assert.equal(text(component.render(60)), native);
    assert.equal(component.text, source);
  }
  assert.equal(state.warning, 1, "runtime errors are reported without flooding redraws");
});

test("actual missing APIs and changed component shapes are rejected before patching", () => {
  const options = { enabled: () => true, images: () => false, foreground: () => "#ffffff", math() {}, warn() {} };
  const originals = [tui.Markdown.prototype.render, tui.Box.prototype.render, tui.Text.prototype.render];
  for (const name of ["Markdown", "visibleWidth", "getCellDimensions", "renderLatex"]) {
    assert.throws(
      () => installAdapter({ ...tui, [name]: undefined }, "9.9.9", options),
      /APIs are missing.*Native rendering retained/,
    );
  }
  class ChangedMarkdown {
    constructor() {
      this.text = "";
      this.paddingX = 0;
      this.paddingY = 0;
      this.theme = {};
    }
    render() {
      return [];
    }
    renderToken() {
      return [];
    }
    renderInlineTokens() {
      return "";
    }
    invalidate() {}
    applyDefaultStyle(text) {
      return text;
    }
  }
  assert.throws(
    () => installAdapter({ ...tui, Markdown: ChangedMarkdown }, "1.5.0", options),
    /component shape changed/,
  );
  assert.deepEqual([tui.Markdown.prototype.render, tui.Box.prototype.render, tui.Text.prototype.render], originals);
});
