import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { fileLink } from "../../src/markdown/links.ts";
import { piVersion, plainTheme, sdk, sdkFile, tui } from "../support/host.mjs";

const { resolveLinkUrl } = await import(sdkFile("utils/paths.js").href);
const strip = (rows) => rows.map(tui.stripTerminalSequences).join("\n").replace(/ +$/gm, "");
/** The address under every visible character, so a link that leaks past its text or stops short is seen. */
function linkedText(rows) {
  const found = [];
  for (const row of rows)
    for (let column = 0; column < tui.visibleWidth(row); column++) {
      const url = tui.getOsc8LinkAtColumn(row, column);
      if (!url) continue;
      const char = tui.stripTerminalSequences(tui.sliceByColumn(row, column, 1));
      if (found.at(-1)?.url === url) found.at(-1).text += char;
      else found.push({ url, text: char });
    }
  return found;
}

function fixture(t, { hyperlinks = true, options = {} } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "rich-link-render-"));
  mkdirSync(join(cwd, "src"));
  for (const file of ["src/main.ts", "my file.md"]) writeFileSync(join(cwd, file), "");
  const caps = tui.getCapabilities();
  tui.setCapabilities({ images: null, hyperlinks, trueColor: true });
  sdk.initTheme("dark", false);
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    foreground: () => "#eeeeee",
    math: () => undefined,
    frames: () => "open",
    resolveLink: (href) => fileLink(href, cwd),
    warn: () => assert.fail("native fallback"),
    ...options,
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(caps);
    rmSync(cwd, { recursive: true, force: true });
  });
  // The theme Pi gives its own messages, and the plain one cards and other extensions use.
  const host = { ...plainTheme, resolveLink: (href) => resolveLinkUrl(href, cwd) };
  const render = (source, { width = 80, theme = host } = {}) => new tui.Markdown(source, 0, 0, theme).render(width);
  return { cwd, host, render, url: (file) => pathToFileURL(join(cwd, file)).href };
}

test("Markdown file links open the existing file, with or without a resolver in the theme", (t) => {
  const { render, url, host } = fixture(t);
  for (const theme of [host, plainTheme]) {
    assert.deepEqual(linkedText(render("See [main](src/main.ts:12) and [notes](my%20file.md).", { theme })), [
      { url: url("src/main.ts"), text: "main" },
      { url: url("my file.md"), text: "notes" },
    ]);
    const missing = render("See [old](src/gone.ts:3).", { theme });
    assert.deepEqual(linkedText(missing), [], "a click that would lead nowhere is not offered");
    assert.equal(strip(missing), "See old (src/gone.ts:3).");
  }
});

test("the file of a link is looked for once, whoever looks", (t) => {
  const { render, host } = fixture(t);
  const looked = [];
  const theme = { ...host, resolveLink: (href) => (looked.push(href), host.resolveLink(href)) };
  for (const [source, paths] of [
    ["[main](src/main.ts:12)", ["src/main.ts:12"]],
    ["[old](src/gone.ts)", ["src/gone.ts"]],
    ['<a href="src/main.ts">main</a>', ["src/main.ts"]],
    ["`src/main.ts`", ["src/main.ts"]],
    ["[notes](my%20file.md)", ["my%20file.md", "my file.md", "my file.md"]],
  ]) {
    looked.length = 0;
    render(source, { theme });
    assert.deepEqual(looked, paths, source);
  }
});

test("showLinkUrls prints targets next to clickable links, in Markdown and in HTML", (t) => {
  const { render, host, url } = fixture(t);
  const theme = { ...host, showLinkUrls: true };
  assert.equal(strip(render("[main](src/main.ts)", { theme })), "main (src/main.ts)");
  const html = render('Open <a href="src/main.ts">main</a> now', { theme });
  assert.equal(strip(html), "Open main (src/main.ts) now");
  assert.deepEqual(linkedText(html), [{ url: url("src/main.ts"), text: "main" }]);
  assert.equal(strip(render('Open <a href="src/main.ts">main</a> now')), "Open main now");
});

test("paths in backticks open the file they name and look like any other code", (t) => {
  const { render, url } = fixture(t);
  assert.deepEqual(linkedText(render("Edit `src/main.ts:12`, not `src/gone.ts` or `npm test`.")), [
    { url: url("src/main.ts"), text: "src/main.ts:12" },
  ]);
  assert.deepEqual(
    linkedText(render("[the `src/main.ts` file](https://example.test/)")),
    [{ url: "https://example.test/", text: "the src/main.ts file" }],
    "code inside a link belongs to that link",
  );
});

test("render.fileLinks off and terminals without hyperlinks keep plain code", (t) => {
  const { render } = fixture(t, { options: { fileLinks: () => false } });
  assert.deepEqual(linkedText(render("`src/main.ts`")), []);
});

test("links stay whole through lists, tables, quotes, headings and wrapping", (t) => {
  const { render, url } = fixture(t);
  const target = url("src/main.ts");
  for (const source of [
    "- item [the main entry point of this tool](src/main.ts) end",
    "> quoted [the main entry point of this tool](src/main.ts) end",
    "## About [the main entry point of this tool](src/main.ts)",
    "| File | Use |\n| - | - |\n| [the main entry point of this tool](src/main.ts) | start |",
  ]) {
    for (const width of [24, 60]) {
      const links = linkedText(render(source, { width }));
      assert.ok(links.length > 0 && links.every((link) => link.url === target), `${source} at ${width}`);
      assert.equal(
        links
          .map((link) => link.text)
          .join("")
          .replace(/\s+/g, ""),
        "themainentrypointofthistool",
        `${source} at ${width}`,
      );
    }
  }
});
