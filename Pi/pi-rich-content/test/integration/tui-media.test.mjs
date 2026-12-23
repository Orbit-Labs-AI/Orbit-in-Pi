import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { ThumbnailCache } from "../../src/pictures/thumbnail-cache.ts";
import { tui, sdk, piVersion, styledTheme, sdkFile } from "../support/host.mjs";
import { renderedCells } from "../support/terminal.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (lines) => tui.stripTerminalSequences(lines.join("\n"));
const pink = (value) => `\x1b[48;2;80;32;75m${value}\x1b[49m`;
const formula = String.raw`$$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$$`;

function fixture(t, options = {}) {
  const caps = tui.getCapabilities();
  tui.setCapabilities({ images: "kitty", hyperlinks: false, trueColor: true });
  tui.setCellDimensions({ widthPx: 8, heightPx: 16 });
  const state = { diagrams: true, streaming: false };
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    foreground: () => "#fff",
    // Model the non-placeholder backend, where colored/nested math stays text.
    placeholders: () => false,
    diagrams: () => state.diagrams,
    math: () => assert.fail("Colored or nested math must stay in text"),
    warn: () => assert.fail("Unexpected native fallback"),
    ...options,
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(caps);
  });
  const markdown = (source) =>
    new tui.Markdown(source, 0, 0, styledTheme, undefined, {
      transform: (value, availableWidth) =>
        adapter.transform(value, { messageType: "assistant", isStreaming: state.streaming, availableWidth }),
    });
  const card = (source) => {
    const box = new tui.Box(1, 1, pink);
    box.addChild(markdown(source));
    return box;
  };
  return { adapter, state, markdown, card };
}

for (const [type, source, expected] of [
  ["flowchart", "flowchart LR\n A[Start] --> B[End]", ["Start", "End"]],
  ["sequence", "sequenceDiagram\n participant A\n participant B\n A->>B: Hello\n B-->>A: Hi", ["Hello", "Hi"]],
  ["class", "classDiagram\n class Animal\n Animal <|-- Cat", ["Animal", "Cat"]],
  ["state", "stateDiagram-v2\n [*] --> Start\n Start --> End\n End --> [*]", ["Start", "End"]],
  ["entity relationship", "erDiagram\n CUSTOMER ||--o{ ORDER : places", ["CUSTOMER", "ORDER", "places"]],
]) {
  test(`${type} Mermaid renders inside a colored card with full background coverage`, async (t) => {
    const { card } = fixture(t);
    const lines = card("```mermaid\n" + source + "\n```").render(64);
    assert.match(plain(lines), /Mermaid · diagram/);
    for (const label of expected) assert.ok(plain(lines).includes(label));
    const cells = await renderedCells(lines, 64);
    assert.ok(cells.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === 0x50204b)));
  });
}

test("a fitting diagram is not rejected solely for decorative frame padding", async (t) => {
  const { card } = fixture(t);
  const lines = card("```mermaid\nflowchart LR\n A[Input] --> B[Render] --> C[Output]\n```").render(40);
  assert.match(plain(lines), /Mermaid · diagram/);
  assert.doesNotMatch(plain(lines), /flowchart LR/);
  assert.ok(lines.every((line) => tui.visibleWidth(line) <= 40));
  const rows = await renderedCells(lines, 40);
  assert.ok(rows.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === 0x50204b)));
});

test("unsupported, lossy, oversized, unclosed, disabled, and streaming diagrams retain literal source", (t) => {
  const { markdown, state, adapter } = fixture(t);
  for (const source of [
    'pie\n "A" : 5',
    "flowchart LR\n A --> B\n This is not a supported statement",
    "flowchart LR\n A[" + "X".repeat(200) + "] --> B",
    "flowchart TD\n" + "%% comment\n".repeat(900),
  ]) {
    const lines = markdown("```mermaid\n" + source + "\n```").render(64);
    assert.match(plain(lines), /Mermaid · source/);
    assert.doesNotMatch(plain(lines), /Mermaid · diagram/);
    assert.ok(lines.every((line) => tui.visibleWidth(line) <= 64));
  }
  const valid = "```mermaid\nflowchart LR\n A --> B\n```";
  const component = markdown(valid);
  state.diagrams = false;
  assert.match(plain(component.render(64)), /Mermaid · source/);
  state.diagrams = true;
  state.streaming = true;
  adapter.invalidate();
  assert.match(plain(component.render(64)), /Mermaid · source/);
  state.streaming = false;
  adapter.invalidate();
  assert.match(plain(component.render(64)), /Mermaid · diagram/);
  const narrow = component.render(12);
  assert.ok(narrow.every((line) => tui.visibleWidth(line) <= 12));
  assert.equal(
    narrow
      .slice(1, -1)
      .map((line) => plain([line]).slice(2, -2))
      .join("")
      .replace(/\s/g, ""),
    "flowchartLRA-->B",
  );
  assert.doesNotMatch(plain(narrow), /· diagram/);
  assert.match(plain(component.render(64)), /Mermaid · diagram/);
  assert.match(plain(markdown(valid.slice(0, -4)).render(64)), /Mermaid · source/);
  assert.match(plain(markdown("````text\n" + valid + "\n````").render(64)), /flowchart LR/);
  assert.equal(component.text, valid);
});

test("colored and padded math stays centered, frameless, and free of pixel-image reservations", async (t) => {
  const { card, markdown } = fixture(t);
  const box = card(formula + "\n\n> " + formula + "\n\n```math\n\\sum_{k=1}^n k\n```");
  const lines = box.render(64);
  assert.doesNotMatch(plain(lines), /Equation · text|[╭╰]/);
  assert.match(plain(lines), /┌────────/);
  assert.match(plain(lines), /x = ────────────────/);
  assert.doesNotMatch(lines.join("\n"), /\x1b_G|\x1b\]1337;/);
  const cells = await renderedCells(lines, 64);
  assert.ok(cells.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === 0x50204b)));
  const padded = new tui.Box(1, 0);
  const child = markdown(formula);
  padded.addChild(child);
  assert.doesNotMatch(padded.render(64).join("\n"), /\x1b_G/);
});

test("transparent and partially transparent thumbnail pixels inherit the card background", async (t) => {
  const thumbnail = {
    columns: 2,
    rows: 2,
    widthPx: 2,
    heightPx: 3,
    pixels: new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 128, 0, 255, 0, 255, 0, 0, 0, 0]),
  };
  const { card } = fixture(t, { thumbnail: () => thumbnail });
  const lines = card("![Transparent](image.png)").render(40);
  assert.match(plain(lines), /Image · thumbnail/);
  assert.match(plain(lines), /▀.*▄/);
  assert.doesNotMatch(lines.join("\n"), /\x1b_G|\x1b\]1337;/);
  const rows = await renderedCells(lines, 40);
  assert.ok(rows.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === 0x50204b)));
  const blueHalf = rows.flat().find((cell) => cell.text === "▄");
  assert.equal(blueHalf.fg, (40 << 16) | (16 << 8) | 165, "partial alpha blends against the pink surface, not black");
});

test("actual local thumbnails arrive asynchronously, resize safely, and leave source unchanged", async (t) => {
  let cache;
  const { card, adapter } = fixture(t, { thumbnail: (...args) => cache.get(...args) });
  cache = new ThumbnailCache({
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    dimensions: (data, mime) => tui.getImageDimensions(data, mime) ?? undefined,
    onChange: () => adapter.invalidate(),
  });
  t.after(() => cache.dispose());
  const source = "![Local](assets/demo.png)";
  const box = card(source);
  for (const width of [80, 40, 24]) {
    assert.doesNotMatch(plain(box.render(width)), /Image · thumbnail/);
    for (let attempt = 0; attempt < 150 && !/[▀▄]/.test(plain(box.render(width))); attempt++) await pause(20);
    const lines = box.render(width);
    assert.match(plain(lines), /Image · thumb/);
    assert.match(plain(lines), /[▀▄]/);
    assert.ok(lines.every((line) => tui.visibleWidth(line) <= width));
    const rows = await renderedCells(lines, width);
    assert.ok(
      rows.every((row) => row.every((cell) => !cell.bgDefault)),
      "including transparent image edges and all padding",
    );
    assert.ok(rows.every((row) => row[0].bg === 0x50204b && row.at(-1).bg === 0x50204b));
  }
  assert.equal(cache.status().completed, 3);
  assert.equal(box.children[0].text, source);
});

test("image-only paragraphs and HTML <img> blocks support pictures, while inline and code images are not decoded", (t) => {
  const requests = [];
  const { markdown, state, adapter } = fixture(t, {
    thumbnail: (href) => {
      requests.push(href);
      return undefined;
    },
  });
  const images = markdown("![One](one.png) ![Two](two.png)");
  assert.equal((plain(images.render(80)).match(/Image · reference/g) ?? []).length, 2);
  assert.deepEqual(requests, ["one.png", "two.png"]);
  requests.length = 0;
  markdown("Inline ![Image](inline.png).\n\n`![Code](code.png)`\n\n```md\n![Fence](fence.png)\n```").render(80);
  assert.deepEqual(requests, []);
  markdown('<img src="html.png" alt="Logo">').render(80);
  assert.deepEqual(requests, ["html.png"], "block HTML images take the same local-only path as Markdown images");
  requests.length = 0;
  state.streaming = true;
  adapter.invalidate();
  images.render(80);
  assert.deepEqual(requests, []);
});

test("the real tool-result shell preserves pending/success/error backgrounds and literal Text outputs", async (t) => {
  fixture(t);
  sdk.initTheme("dark", false);
  const { theme } = await import(sdkFile("modes/interactive/theme/theme.js").href);
  const tool = new sdk.ToolExecutionComponent(
    "display",
    "synthetic",
    {},
    {},
    {
      renderCall: () => new tui.Text("display", 0, 0),
      renderResult: (result) => new tui.Markdown(result.content[0].text, 0, 0, sdk.getMarkdownTheme()),
    },
    { requestRender() {} },
    "/synthetic",
  );
  const content = [{ type: "text", text: "## Heading\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```ts\nconst n = 1;\n```" }];
  for (const [partial, error, role] of [
    [true, false, "toolPendingBg"],
    [false, false, "toolSuccessBg"],
    [false, true, "toolErrorBg"],
  ]) {
    tool.updateResult({ content, isError: error }, partial);
    const lines = tool.render(64).filter((line) => line !== "");
    const rows = await renderedCells(lines, 64);
    const expected = Number.parseInt(tui.colorToHex(theme.colors[role]).slice(1), 16);
    assert.ok(
      rows.every((row) => row.every((cell) => !cell.bgDefault && cell.bg === expected)),
      role,
    );
    assert.doesNotMatch(plain(lines), /## Heading|```ts/);
  }
  const raw = new sdk.ToolExecutionComponent(
    "literal-output",
    "synthetic-raw",
    {},
    {},
    undefined,
    { requestRender() {} },
    "/synthetic",
  );
  raw.updateResult({ content: [{ type: "text", text: "## literal\x1b[0m tail" }], isError: false }, false);
  assert.match(plain(raw.render(64)), /## literal/);
  const rows = await renderedCells(
    raw.render(64).filter((line) => line !== ""),
    64,
  );
  assert.ok(rows.every((row) => row.every((cell) => !cell.bgDefault)));
});
