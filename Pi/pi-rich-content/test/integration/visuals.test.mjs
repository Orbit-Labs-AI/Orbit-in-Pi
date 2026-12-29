import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { Resvg } from "@resvg/resvg-js";
import { createDraftPreview } from "../../src/input/draft.ts";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { VisualCache } from "../../src/pictures/visual-cache.ts";
import { collectVisuals, createVisuals, loadPicture } from "../../src/pictures/visuals.ts";
import { imageIdAt, KittyTransport } from "../../src/terminal/kitty.ts";
import { tui, sdk, sdkFile, piVersion } from "../support/host.mjs";
import { capabilities, frame } from "../support/viewer.mjs";
import { noisePng, plainPng } from "../support/visual-fixtures.mjs";
const { createMermaidMarkdownTransformer } = await import(sdkFile("modes/interactive/components/mermaid.js").href);
const { getThemeByName } = await import(sdkFile("modes/interactive/theme/theme.js").href);
const png = new Resvg(
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="16"><rect width="64" height="16" fill="red"/></svg>',
)
  .render()
  .asPng();
const source = "```mermaid\nflowchart LR\nA[Complete first] --> B[Complete last]\n```";
const data = `data:image/png;base64,${png.toString("base64")}`;

sdk.initTheme("dark", false);
test("visual selection preserves exact diagrams, resolves reference images and ignores incomplete/literal fences", () => {
  const text =
    source + "\n\n![Plot][p]\n\n[p]: ./plot.png\n\n```js\n```mermaid\n```\n\n```mermaid\nflowchart LR\nA-->B";
  const items = collectVisuals(tui, text);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    kind: "mermaid",
    source: "flowchart LR\nA[Complete first] --> B[Complete last]",
    title: "Mermaid · 1",
  });
  assert.equal(items[1].source, "./plot.png");
  assert.deepEqual(collectVisuals(tui, "x".repeat(256001)), []);
});

test("full visual renderer precedes native grok conversion without mutating source or options", () => {
  const seen = [],
    context = { messageType: "assistant", isStreaming: false, availableWidth: 60 };
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    foreground: () => "#ffffff",
    math: () => undefined,
    diagrams: () => true,
    warn: () => assert.fail("native fallback"),
    visual: (visual, width, scope) => {
      seen.push({ visual, width, scope });
      return ["FULL VISUAL"];
    },
  });
  try {
    const native = createMermaidMarkdownTransformer({ getMode: () => "final" });
    const options = {
      transform: (text, width) => adapter.transform(native(text, { ...context, availableWidth: width }), context),
    };
    const markdown = new tui.Markdown(source, 0, 0, sdk.getMarkdownTheme(), undefined, options);
    const installedOptions = markdown.options;
    const result = markdown.render(60).map(strip).join("\n");
    assert.match(result, /FULL VISUAL/);
    assert.doesNotMatch(result, /Complete first|Mermaid · source/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].visual.source, collectVisuals(tui, source)[0].source);
    assert.equal(markdown.text, source);
    assert.equal(markdown.options, installedOptions);
    assert.equal(markdown.options.transform, options.transform);
    const input = new tui.Markdown(source, 0, 0, sdk.getMarkdownTheme());
    adapter.useInput(input);
    adapter.renderInput(() => ({ lines: [...input.render(60)], provisional: false }));
    assert.equal(seen.at(-1).scope, "input");
    const incomplete = new tui.Markdown(source.slice(0, -3), 0, 0, sdk.getMarkdownTheme(), undefined, options);
    assert.match(incomplete.render(60).map(strip).join("\n"), /Complete first/);
    assert.equal(seen.length, 2);
  } finally {
    adapter.dispose();
  }
});

test("a diagram in an answer that streams in does not make Pi read the whole answer again in each frame", (t) => {
  const lexer = t.mock.method(tui.Marked.prototype, "lexer").mock;
  let rich = true;
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    foreground: () => "#ffffff",
    math: () => undefined,
    diagrams: () => rich,
    warn: () => assert.fail("native fallback"),
    visual: ({ source: diagram }) => [`DRAWN ${diagram.split("\n")[1]}`],
  });
  t.after(() => adapter.dispose());
  const native = createMermaidMarkdownTransformer({ getMode: () => "streaming" });
  let read = 0;
  const transformers = [
    (text, context) => {
      const before = lexer.callCount();
      const answer = native(text, context);
      read += lexer.callCount() - before;
      return answer;
    },
    (text, context) => adapter.transform(text, context),
  ];
  const answer = () =>
    new sdk.AssistantMessageComponent(undefined, false, sdk.getMarkdownTheme(), "Thinking", 1, transformers);
  const show = (component, text, streaming) => {
    component.updateContent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, streaming);
    return component.render(80).map(strip);
  };
  const text = [
    "~~~Mermaid theme\nflowchart LR\nA --> B\n~~~",
    "1. In a list:\n\n    ````mermaid\n    flowchart LR\n    C --> D\n    ````",
    "> ``` MERMAID\n> flowchart LR\n> E --> F\n> ```",
    "````md\n```Mermaid\nas it is written\n```\n````",
    "Then the text goes on, sentence by sentence.",
  ].join("\n\n");
  const streamed = answer();
  for (let end = 1; end < text.length; end += 7) show(streamed, text.slice(0, end), true);
  const rows = show(streamed, text, false);
  assert.equal(read, 0, "Pi's own transformer finds nothing to draw");
  assert.deepEqual(rows, show(answer(), text, false), "and the end looks like an answer that came at once");
  for (const drawn of ["DRAWN A --> B", "DRAWN C --> D", "DRAWN E --> F"])
    assert.ok(
      rows.some((row) => row.includes(drawn)),
      drawn,
    );
  assert.ok(
    rows.some((row) => row.includes("```Mermaid")),
    "an example keeps the spelling it was written with",
  );
  rich = false;
  show(answer(), text, false);
  assert.ok(read > 0, "with rich diagrams off, Pi's own are drawn");
});

test("input and dock image tokens never bypass the exact-file draft loader", () => {
  const seen = [];
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    foreground: () => "#ffffff",
    math: () => undefined,
    warn: () => assert.fail("native fallback"),
    visual: (visual, _width, scope) => {
      seen.push({ visual, scope });
      return ["UNAUTHORIZED VISUAL"];
    },
  });
  let text = "";
  const draft = createDraftPreview(tui, {
    cwd: tmpdir(),
    ui: {
      getEditorText: () => text,
      theme: getThemeByName("dark"),
      confirm: async () => assert.fail("no consent requested"),
    },
    host: { mode: "regular", terminal: { rows: 40, write() {} } },
    enabled: () => true,
    showImages: () => true,
    markdownTheme: sdk.getMarkdownTheme,
    useDraft: (component) => adapter.useDraft(component),
    useInput: (component) => adapter.useInput(component),
    renderImage: () => assert.fail("nobody approved it"),
    clearMath: () => adapter.clearDraft(),
    requestRender() {},
  });
  try {
    for (const href of [data, "./cost$.png", "../outside$.png", "https://example.invalid/cost$.png"]) {
      text = `![cost$](${href})`;
      assert.doesNotMatch(draft.render(80).map(strip).join("\n"), /UNAUTHORIZED VISUAL/);
      assert.doesNotMatch(draft.image(href, 80).lines.map(strip).join("\n"), /UNAUTHORIZED VISUAL/);
    }
    assert.deepEqual(seen, []);
    new tui.Markdown(`![cost$](${data})`, 0, 0, sdk.getMarkdownTheme()).render(80);
    assert.equal(seen.length, 1, "transcript embedded images retain their separate policy");
    assert.equal(seen[0].scope, "transcript");
  } finally {
    draft.dispose();
    adapter.dispose();
  }
});

test("formula admissions cannot starve a later complete diagram", () => {
  const caps = tui.getCapabilities();
  tui.setCapabilities({ ...caps, images: "kitty" });
  let diagrams = 0;
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#ffffff",
    math: () => undefined,
    warn: () => assert.fail("native fallback"),
    visual: () => {
      diagrams++;
      return ["FULL VISUAL"];
    },
  });
  try {
    const markdown = new tui.Markdown(
      Array(10).fill("$$x$$").join("\n\n") + "\n\n" + source,
      0,
      0,
      sdk.getMarkdownTheme(),
    );
    assert.match(markdown.render(60).map(strip).join("\n"), /FULL VISUAL/);
    assert.equal(diagrams, 1);
  } finally {
    adapter.dispose();
    tui.setCapabilities(caps);
  }
});

test("inline transport reattachment unwinds visual owners before underlying math observers", async () => {
  const service = createVisuals(tui, {
    placeholders: () => tui.getCapabilities().images === "kitty",
    cwd: tmpdir(),
    enabled: () => true,
    images: () => false,
    fullscreen: () => false,
    rows: () => 40,
    theme: () => "dark",
    onChange() {},
  });
  const first = { write() {} },
    second = { write() {} },
    originalFirst = first.write,
    originalSecond = second.write;
  const lower = new KittyTransport({ enabled: () => false });
  lower.attach(first);
  service.attach(first);
  const attached = first.write;
  service.attach(first);
  assert.equal(first.write, attached);
  service.detach();
  lower.attach(second);
  service.attach(second);
  assert.equal(first.write, originalFirst);
  await service.dispose();
  lower.dispose();
  assert.equal(second.write, originalSecond);
});

test("automatic image visuals fit both axes asynchronously and honor disabled images without launching work", async () => {
  let enabled = false;
  const service = createVisuals(tui, {
    placeholders: () => tui.getCapabilities().images === "kitty",
    cwd: tmpdir(),
    enabled: () => true,
    images: () => enabled,
    fullscreen: () => false,
    rows: () => 40,
    theme: () => "dark",
    onChange() {},
  });
  try {
    assert.match(
      service.render({ kind: "image", source: data }, 32, { scope: "transcript", authorized: true }).join(""),
      /disabled/,
    );
    assert.equal(service.cache.status().workerStarts, 0);
    enabled = true;
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("visual deadline")), 10000);
      const unsubscribe = service.subscribe(() => {
        if (service.cache.status().completed) {
          clearTimeout(timer);
          unsubscribe();
          resolve();
        }
      });
    });
    let pending = 0;
    assert.match(
      service
        .render({ kind: "image", source: data }, 32, {
          scope: "transcript",
          authorized: true,
          pending: () => pending++,
        })
        .join(""),
      /drawing…/,
    );
    assert.equal(pending, 1, "a loading visual tells its caller to wait");
    await ready;
    const lines = service.render({ kind: "image", source: data }, 32, {
      scope: "transcript",
      authorized: true,
      pending: () => pending++,
    });
    assert.equal(pending, 1, "a finished visual does not");
    assert.ok(lines.every((line) => tui.visibleWidth(line) <= 32));
    assert.ok(lines.length <= 25);
    assert.match(lines.map(strip).join("\n"), /ANSI preview|Fit/);
    assert.equal(service.cache.status().failures, 0);
    const starts = service.cache.status().workerStarts;
    assert.match(
      service
        .render({ kind: "image", source: "https://example.invalid/private.png" }, 80, { scope: "transcript" })
        .join(""),
      /Picture not shown · it is on the web and is not loaded here/,
    );
    assert.equal(service.cache.status().workerStarts, starts);
  } finally {
    await service.dispose();
  }
});

/** Pictures of a folder in answers. As in a session, those that wait are asked for again only when something changed. */
async function gallery(t) {
  capabilities(t);
  let rows = 40;
  const root = await mkdtemp(join(tmpdir(), "rich-visual-gallery-")),
    cwd = join(root, "cwd");
  await mkdir(cwd);
  const writes = [];
  const service = createVisuals(tui, {
    placeholders: () => tui.getCapabilities().images === "kitty",
    cwd,
    enabled: () => true,
    images: () => true,
    fullscreen: () => true,
    rows: () => rows,
    theme: () => "dark",
    onChange() {},
  });
  service.attach({
    write: (text) => {
      writes.push(text);
    },
  });
  t.after(async () => {
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const change = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(new Error("a picture waits, but nothing is being drawn"));
      }, 5000);
      const stop = service.subscribe(() => {
        clearTimeout(timer);
        stop();
        resolve();
      });
    });
  const show = async (hrefs, width, height = rows) => {
    rows = height;
    for (;;) {
      let waiting = 0;
      const shown = hrefs.map((source) =>
        service.render({ kind: "image", source }, width, {
          scope: "transcript",
          pending: () => {
            waiting++;
          },
        }),
      );
      if (!waiting) return shown.map((lines) => tui.stripTerminalSequences(lines.at(-1)));
      await change();
    }
  };
  return { cwd, service, show, writes };
}

test("however many pictures are asked for at once, all are drawn, after a resize too", async (t) => {
  const { cwd, service, show } = await gallery(t);
  const names = Array.from({ length: 20 }, (_, i) => `p${i}.png`);
  for (const [i, name] of names.entries()) await writeFile(join(cwd, name), noisePng(40 + i, 30));
  assert.equal((await show(names, 80)).filter((row) => /to zoom/.test(row)).length, 20);
  const drawn = service.cache.status().completed;
  await show(names, 80);
  assert.equal(service.cache.status().completed, drawn, "drawing them again needs no work");
  assert.equal((await show(names, 100, 41)).filter((row) => /to zoom/.test(row)).length, 20);
  assert.equal(
    (await show(names, 80, 40)).filter((row) => /to zoom/.test(row)).length,
    20,
    "also when the window gets its first size back",
  );
  await writeFile(join(cwd, "p0.png"), noisePng(60, 90));
  const before = service.cache.status().completed;
  await show(["p0.png"], 80);
  assert.equal(
    service.cache.status().completed,
    before + 1,
    "a picture made again under the same name is shown as it is now",
  );
});

test("a large picture is scaled down, and one that is not shown says why", async (t) => {
  const { cwd, show } = await gallery(t);
  tui.setCellDimensions({ widthPx: 18, heightPx: 38 });
  // A full-screen screenshot of a MacBook: 5.9 megapixels.
  await writeFile(join(cwd, "screen.png"), plainPng(3024, 1964));
  // As full of detail as a photo: at the size of its cells it takes 4 MB, and the terminal gets 2 MB at most.
  await writeFile(join(cwd, "photo.png"), noisePng(1200, 760));
  await writeFile(join(cwd, "poster.png"), plainPng(30_000, 30_000, false));
  await writeFile(join(cwd, "notes.png"), "no picture");
  await writeFile(join(cwd, "../outside.png"), png);
  await writeFile(join(cwd, "broken.png"), noisePng(20, 20).subarray(0, 200));
  const rows = await show(
    ["screen.png", "photo.png", "poster.png", "notes.png", "broken.png", "gone.png", "../outside.png"],
    120,
  );
  for (const [index, expected] of [
    /to zoom/,
    /to zoom/,
    /it has 900 megapixels, and 50 are the most/,
    /it is no PNG, JPEG, GIF or WebP/,
    /it cannot be decoded/,
    /there is no such file/,
    /outside the working directory; the viewer asks/,
  ].entries())
    assert.match(rows[index], expected);
  const signal = new AbortController().signal,
    { data, mimeType } = await loadPicture("screen.png", { cwd, signal, allow: async () => false });
  const { widthPx, heightPx } = tui.getImageDimensions(data, mimeType);
  assert.ok(widthPx > 2400 && widthPx * heightPx <= 4_000_000 && Math.abs(widthPx / heightPx - 3024 / 1964) < 0.01);
  await assert.rejects(loadPicture("poster.png", { cwd, signal, allow: async () => false }), /900 megapixels/);
});

test("a diagram for another height replaces the one before it, and asks once what the terminal can do", async (t) => {
  capabilities(t);
  t.mock.method(VisualCache.prototype, "drawing", (request, key) => ({ state: "ready", key, frame: frame(request) }));
  let rows = 60;
  const asked = { enabled: 0, images: 0, placeholders: 0 };
  const ask = (name) => () => {
    asked[name]++;
    return true;
  };
  const service = createVisuals(tui, {
    cwd: tmpdir(),
    enabled: ask("enabled"),
    images: ask("images"),
    placeholders: ask("placeholders"),
    fullscreen: () => true,
    rows: () => rows,
    theme: () => "dark",
    onChange() {},
  });
  t.after(() => service.dispose());
  const show = async (height) => {
    rows = height;
    const [row] = service.render({ kind: "mermaid", source: "flowchart LR\nA --> B" }, 80, { scope: "transcript" });
    // One turn later the pictures are sent, and those nobody asked for are gone.
    await Promise.resolve();
    return imageIdAt(row);
  };
  const tall = await show(60);
  assert.deepEqual(asked, { enabled: 2, images: 2, placeholders: 2 }, "for the drawing, and before it is sent");
  assert.equal(await show(41), tall, "24 rows either way");
  const low = await show(30);
  assert.notEqual(low, tall);
  assert.equal(service.shownAs(tall), undefined);
  assert.equal(service.shownAs(low).kind, "mermaid");
});

test("draft references cannot use transcript image access even when called directly", async () => {
  const service = createVisuals(tui, {
    placeholders: () => tui.getCapabilities().images === "kitty",
    cwd: tmpdir(),
    enabled: () => true,
    images: () => true,
    fullscreen: () => false,
    rows: () => 40,
    theme: () => "dark",
    onChange() {},
  });
  try {
    for (const scope of ["input", "draft"]) {
      assert.match(service.render({ kind: "image", source: data }, 80, { scope }).join(""), /exact-file loader/);
    }
    assert.equal(service.cache.status().workerStarts, 0);
    assert.equal(service.draftCache.status().workerStarts, 0);
  } finally {
    await service.dispose();
  }
});

test("removing an approved draft image revokes queued and cached visuals without clearing the transcript", async () => {
  const root = await mkdtemp(join(tmpdir(), "rich-visual-revoke-"));
  const cwd = join(root, "cwd");
  await mkdir(cwd);
  const path = join(root, "outside.png");
  await writeFile(path, png);
  const service = createVisuals(tui, {
    placeholders: () => tui.getCapabilities().images === "kitty",
    cwd,
    enabled: () => true,
    images: () => true,
    fullscreen: () => false,
    rows: () => 40,
    theme: () => "dark",
    onChange() {},
  });
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    foreground: () => "#ffffff",
    math: () => undefined,
    warn: () => assert.fail("native fallback"),
    visual: (visual, width, scope) => service.render(visual, width, scope),
    clearVisual: (scope) => service.clearScope(scope),
  });
  let text = path,
    approvals = 0,
    showImages = true;
  const draft = createDraftPreview(tui, {
    cwd,
    ui: {
      getEditorText: () => text,
      theme: getThemeByName("dark"),
      confirm: async () => {
        approvals++;
        return true;
      },
    },
    host: { mode: "regular", terminal: { rows: 40, write() {} } },
    enabled: () => true,
    showImages: () => showImages,
    markdownTheme: sdk.getMarkdownTheme,
    useDraft: (component) => adapter.useDraft(component),
    useInput: (component) => adapter.useInput(component),
    renderImage: (source, width, rows, scope) =>
      service.render({ kind: "image", source }, width, { scope, authorized: true, maxRows: rows }),
    clearMath: () => adapter.clearDraft(),
    clearVisuals: () => service.clearDraftData(),
    approveKey: () => "⌃⇧I",
    requestRender() {},
  });
  const until = async (predicate) => {
    for (let i = 0; i < 500; i++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("draft visual deadline");
  };
  const render = () => draft.render(80).map(strip).join("\n");
  try {
    service.render({ kind: "image", source: data }, 32, { scope: "transcript", authorized: true });
    await until(() => service.cache.status().cached === 1);
    for (const completed of [false, true]) {
      text = path;
      await until(() => render().includes("⌃⇧I to allow preview"));
      await draft.approveImages();
      await until(() => {
        render();
        return service.draftCache.status().pending > 0;
      });
      if (completed) await until(() => service.draftCache.status().cached > 0);
      text = "";
      render();
      assert.equal(service.draftCache.status().pendingBytes, 0);
      assert.equal(service.draftCache.status().cachedBytes, 0);
      await until(() => !service.draftCache.status().retiring);
      assert.equal(service.draftCache.status().cached, 0, "late frames cannot repopulate revoked data");
      assert.equal(service.cache.status().cached, 1, "transcript data has an independent lifetime");
    }
    assert.equal(approvals, 2, "re-adding an outside file needs new exact-file consent");
    text = path;
    await until(() => render().includes("⌃⇧I to allow preview"));
    await draft.approveImages();
    await until(() => {
      render();
      return service.draftCache.status().cached > 0;
    });
    showImages = false;
    render();
    assert.equal(service.draftCache.status().pendingBytes, 0);
    assert.equal(service.draftCache.status().cachedBytes, 0);
  } finally {
    draft.dispose();
    adapter.dispose();
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("viewer reads only the selected exact outside image after invocation-local consent", async () => {
  const root = await mkdtemp(join(tmpdir(), "rich-visual-selection-"));
  await mkdir(join(root, "cwd"));
  const path = join(root, "outside.png");
  await writeFile(path, png);
  let accepted = false,
    calls = 0;
  const request = {
    cwd: join(root, "cwd"),
    signal: new AbortController().signal,
    async allow(names) {
      calls++;
      assert.ok(names.join("\n").includes(path));
      return accepted;
    },
  };
  try {
    assert.equal(await loadPicture(path, request), undefined);
    accepted = true;
    assert.equal((await loadPicture(path, request)).mimeType, "image/png");
    assert.equal(calls, 2);
    await assert.rejects(loadPicture("https://example.invalid/a.png", request), /on the web/);
    assert.equal(calls, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
