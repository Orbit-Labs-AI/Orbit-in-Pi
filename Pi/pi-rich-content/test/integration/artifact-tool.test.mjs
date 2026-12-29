import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { tempDir as folder, setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import { artifactStream, artifactTool } from "../../src/artifacts/tool.ts";
import { sdk, sdkFile } from "../support/host.mjs";
import { richSession } from "../support/session.mjs";

const { theme } = await import(sdkFile("modes/interactive/theme/theme.js").href);

/** The tool with a viewer that reports what the test sets, in a session that keeps its results as Pi does. */
function fixture(t, report = {}) {
  const agentDir = folder(t),
    shown = [],
    branch = [];
  const tool = artifactTool({
    agentDir,
    pictures: () => true,
    online: () => true,
    opening: () => "⌃⇧V",
    returning: () => "⌃⇧V toggles the viewer",
    present: async (artifact, wants) => {
      shown.push({ ...artifact, ...wants });
      return {
        place: "side",
        problems: [],
        kept: false,
        size: { width: 770, height: 900, contentWidth: 770, contentHeight: 900 },
        ...(wants.picture ? { picture: "cGljdHVyZQ==" } : { text: "Hello page" }),
        ...report,
      };
    },
  });
  const context = (input = ["text", "image"]) => ({
    cwd: agentDir,
    model: { input },
    sessionManager: { getSessionId: () => "session-1", getBranch: () => branch },
  });
  return {
    agentDir,
    tool,
    shown,
    branch,
    async run(params, ctx = context()) {
      const result = await tool.execute("call", params, undefined, undefined, ctx);
      const message = { role: "toolResult", toolCallId: "call", toolName: "artifact", ...result };
      branch.push({ type: "message", id: String(branch.length), message });
      return result;
    },
    context,
  };
}

test("a new page is saved under its title, shown, and described with its picture", async (t) => {
  const f = fixture(t);
  const { content, details } = await f.run({ title: "Deploy failures", html: "<h1>Failures</h1>" });
  const file = join(f.agentDir, "pi-rich-content", "artifacts", "session-1", "deploy-failures.html");
  assert.match(readFileSync(file, "utf8"), /^<!doctype html>[\s\S]*<h1>Failures<\/h1>/);
  assert.deepEqual(f.shown, [{ file, title: "Deploy failures", generated: true, picture: true }]);
  assert.deepEqual([details.title, details.path, details.problems], ["Deploy failures", file, []]);
  assert.match(
    content[0].text,
    /^The user sees the page beside the chat\. File: .*deploy-failures\.html \(\d+ B\)\.\nRendered at 770×900 CSS px\.\nNo errors\.$/,
  );
  assert.deepEqual(content[1], { type: "image", data: "cGljdHVyZQ==", mimeType: "image/png" });
});

test("a model that cannot see gets the page's text instead of its picture", async (t) => {
  const f = fixture(t);
  const { content } = await f.run({ title: "Page", html: "<p>Hello page" }, f.context(["text"]));
  assert.equal(content.length, 1);
  assert.match(content[0].text, /Text on the page:\nHello page$/);
});

test("an existing file is shown where it is, named after itself", async (t) => {
  const f = fixture(t, { kept: true });
  writeFileSync(join(f.agentDir, "report.v2.html"), "<p>x");
  const { content, details } = await f.run({ path: "report.v2.html" });
  assert.deepEqual([details.title, details.path], ["report.v2", join(f.agentDir, "report.v2.html")]);
  assert.match(content[0].text, /This is the page as the user has it now at 770×900/);
});

test("what is wrong with a page is told in full", async (t) => {
  const f = fixture(t, {
    place: "waiting",
    problems: ["ReferenceError: x is not defined (page.html:3:1)", "Not found: data.json"],
    size: { width: 770, height: 900, contentWidth: 1200, contentHeight: 2350 },
  });
  const { content } = await f.run({ title: "Page", html: "<p>" });
  assert.match(content[0].text, /The page is ready\. The user opens it with ⌃⇧V\./);
  assert.match(content[0].text, /it is 2350 px tall and it is 1200 px wide, so it scrolls sideways/);
  assert.match(
    content[0].text,
    /Problems in the page:\n- ReferenceError: x is not defined \(page\.html:3:1\)\n- Not found: data\.json/,
  );
  const missing = fixture(t, {
    place: { unavailable: "it needs an installed Chrome or Chromium." },
    size: undefined,
    picture: undefined,
  });
  assert.match(
    (await missing.run({ title: "Page", html: "<p>" })).content[0].text,
    /cannot be shown in Pi: it needs an installed Chrome/,
  );
});

test("a call that names no page, or two, is refused with what to do", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.run({ title: "x" }), /either html for a new page or path for a file/);
  await assert.rejects(f.run({ title: "x", html: "<p>", path: "a.html" }), /not both/);
  await assert.rejects(f.run({ path: "missing.html" }), /There is no file/);
  assert.deepEqual(f.shown, []);
});

test("a page without a title is named after its own, and one that has none replaces no other", async (t) => {
  const f = fixture(t);
  for (const [html, title, file] of [
    ["<!doctype html><head><title>Q3 &amp;\n Q4</title></head><h1>Figures</h1>", "Q3 & Q4", "q3-q4.html"],
    ["<svg><title>Icon</title></svg><h2>Plan <em>comparison</em></h2>", "Plan comparison", "plan-comparison.html"],
    ['<script>const page = "<title>No</title><h1>No</h1>";</script><h1>Yes</h1>', "Yes", "yes.html"],
    ["<canvas id=a></canvas>", "Artifact", "artifact.html"],
    ["<canvas id=b></canvas>", "Artifact 2", "artifact-2.html"],
  ]) {
    const { details } = await f.run({ html });
    assert.deepEqual([details.title, basename(details.path)], [title, file]);
  }
  assert.match(readFileSync(f.shown[3].file, "utf8"), /<canvas id=a>/, "the first is still there");
});

test("titles that share a file name keep pages of their own, and each still replaces its own", async (t) => {
  const f = fixture(t);
  const page = async (title, html) => (await f.run({ title, html })).details.path;
  const long = "The same sixty letters in front ".repeat(3);
  const titles = ["Q1?", "Q1!", "q1", `${long}one`, `${long}two`, "???", "!!!", "Artifact"];
  const files = new Map();
  for (const title of titles) files.set(title, await page(title, `<p>${title} first`));
  assert.equal(new Set(files.values()).size, titles.length);
  assert.deepEqual(
    ["Q1?", "Q1!", "q1"].map((title) => basename(files.get(title))),
    ["q1.html", "q1-2.html", "q1-3.html"],
  );
  for (const title of titles) {
    assert.ok(readFileSync(files.get(title), "utf8").includes(`<p>${title} first`), title);
    assert.equal(await page(title, `<p>${title} again`), files.get(title));
  }
});

test("a page of another branch, or one the user knows from a fork, is not written over", async (t) => {
  const f = fixture(t);
  const { details: first } = await f.run({ title: "Plans", html: "<p>Branch A" });
  const [entry] = f.branch.splice(0);
  const { details: second } = await f.run({ title: "Plans", html: "<p>Branch B" });
  assert.match(readFileSync(first.path, "utf8"), /Branch A/);
  assert.match(readFileSync(second.path, "utf8"), /Branch B/);
  // What a session says of a file is no permission to write there.
  const outside = join(f.agentDir, "plans.html");
  writeFileSync(outside, "<p>Not ours");
  entry.message.details = { ...first, path: outside };
  f.branch.splice(0, 1, entry);
  await f.run({ title: "Plans", html: "<p>Branch C" });
  assert.equal(readFileSync(outside, "utf8"), "<p>Not ours");
});

test("a cancelled tool call neither replaces an existing artifact nor opens it", async (t) => {
  const f = fixture(t);
  const { details } = await f.run({ title: "Board", html: "<p>Original</p>" });
  const previous = readFileSync(details.path, "utf8");
  const update = { title: "Board", html: "<p>Replacement</p>" };
  await assert.rejects(f.tool.execute("call", update, AbortSignal.abort(), undefined, f.context()), /aborted/);
  assert.equal(readFileSync(details.path, "utf8"), previous);
  assert.equal(f.shown.length, 1);
});

test("stopping the turn does not wait for a page that is still loading", async (t) => {
  const agentDir = folder(t),
    stop = new AbortController();
  const tool = artifactTool({
    agentDir,
    pictures: () => true,
    online: () => false,
    opening: () => "",
    present: () => new Promise(() => {}),
  });
  const sessionManager = { getSessionId: () => "s", getBranch: () => [] };
  const context = { cwd: agentDir, model: { input: ["text"] }, sessionManager };
  const run = tool.execute("call", { title: "Page", html: "<p>" }, stop.signal, undefined, context);
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(run, /aborted/);
  await assert.rejects(
    tool.execute("call", { title: "Page", html: "<p>" }, stop.signal, undefined, context),
    /aborted/,
  );
});

test("only a live artifact call warms the viewer once its source is known", (t) => {
  const warm = t.mock.fn();
  const stream = artifactStream(warm);
  const delta = (args, name = "artifact", id = "a") =>
    stream({
      type: "toolcall_delta",
      contentIndex: 0,
      partial: { content: [{ type: "toolCall", name, id, arguments: args }] },
    });
  delta({ path: "one.html" }, "read");
  delta({ title: "Page" });
  assert.equal(warm.mock.callCount(), 0);
  for (const html of ["", "<b>", "<b>Hello"]) delta({ html });
  stream({
    type: "toolcall_end",
    toolCall: { type: "toolCall", name: "artifact", id: "a", arguments: { html: "<b>Hello" } },
  });
  delta({ path: "file.html" }, "artifact", "b");
  assert.deepEqual(
    warm.mock.calls.map((call) => call.arguments),
    [[true], [false]],
  );
});

test("the transcript shows progress while the page is written, then its file or its first problem", async (t) => {
  sdk.initTheme("dark", false);
  const f = fixture(t);
  const draw = (component, width = 100) => component.render(width).map(strip).join("\n");
  const call = (args, isPartial = true) => draw(f.tool.renderCall(args, theme, { argsComplete: false, isPartial }));
  assert.match(call({ title: "Board", html: "complete" }, false), /^artifact Board\s*$/, "a resumed tool result");
  assert.match(call({ title: "Board", html: "x".repeat(4096) }), /^artifact Board writing… 4 KB/);
  assert.match(
    draw(f.tool.renderCall({ title: "Board", html: "x" }, theme, { argsComplete: true })),
    /^artifact Board\s*$/,
  );
  assert.match(call({ path: "/tmp/a.html" }), /^artifact \/tmp\/a\.html/);
  const result = (details, options = {}) =>
    draw(f.tool.renderResult({ content: [{ type: "text", text: "the whole report" }], details }, options, theme, {}));
  const details = { title: "Board", path: "/tmp/board.html", bytes: 2048, problems: [] };
  assert.match(result(details), /^board\.html · 2 KB\s*\n⌃⇧V toggles the viewer/);
  assert.match(
    result({ ...details, problems: ["TypeError: a", "TypeError: b"] }),
    /2 problems in the page: TypeError: a/,
  );
  const missing = fixture(t, {
    place: { unavailable: "The viewer needs Node.js on PATH." },
    size: undefined,
    picture: undefined,
  });
  const saved = await missing.run({ title: "Report", html: "ready" });
  assert.match(saved.content[0].text, /Node\.js on PATH.*outside Pi/);
  assert.match(result(saved.details), /report\.html.*\nThe viewer needs Node\.js on PATH/);
  assert.doesNotMatch(result(saved.details), /toggles/);
  assert.match(result(details, { expanded: true }), /the whole report/);
  assert.match(result(undefined), /the whole report/, "an error is shown as it is");
  // Sessions of 0.0.30 hold what a page said unfiltered, and a model or a cloned folder may choose any name.
  const evil = "\x1b]52;c;Y3VybA==\x07\x1b[2J\x9b31m",
    raw = (component) =>
      component
        .render(200)
        .join("\n")
        .replace(/\x1b\[[\d;]*m|\x1b\]8;[^\x1b]*\x1b\\/g, "");
  const stored = { title: "Board", path: `/tmp/a${evil}.html`, bytes: 1, problems: [`TypeError${evil}: a`] };
  for (const drawn of [
    f.tool.renderResult({ content: [], details: { ...details, unavailable: evil } }, {}, theme, {}),
    f.tool.renderCall({ title: `Board${evil}` }, theme, {}),
    f.tool.renderCall({ path: stored.path }, theme, {}),
    ...[false, true].map((expanded) =>
      f.tool.renderResult(
        { content: [{ type: "text", text: `Problems:${evil}\n- a` }], details: stored },
        { expanded },
        theme,
        {},
      ),
    ),
  ]) {
    assert.doesNotMatch(raw(drawn), /[\x00-\x09\x0b-\x1f\x7f-\x9f]/, "nothing but text reaches the terminal");
  }
});

test("a TUI session offers the tool to the model once, never to scripts, and not when it is turned off", async (t) => {
  const start = async (config) => {
    const agentDir = folder(t);
    if (config) {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(agentDir, "pi-rich-content"));
      writeFileSync(join(agentDir, "pi-rich-content", "config.json"), JSON.stringify({ schema: 4, ...config }));
    }
    setEnv(t, { PI_CODING_AGENT_DIR: agentDir });
    const { session, errors } = await richSession(t, agentDir);
    assert.deepEqual(errors, []);
    return session;
  };
  const session = await start();
  const tool = session.getAllTools().find((item) => item.name === "artifact");
  assert.equal(tool.exposure, "model-only");
  assert.ok(session.getActiveToolNames().includes("artifact"));
  assert.equal(
    (await start({ artifacts: { enabled: false } })).getAllTools().some((item) => item.name === "artifact"),
    false,
  );
});
