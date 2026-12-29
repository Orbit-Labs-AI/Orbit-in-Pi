import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { tempDir as folder } from "../../../../scripts/pi/testkit/files.mjs";
import {
  artifactFile,
  artifactName,
  countFiles,
  saveArtifact,
  sessionFolders,
  shownFile,
} from "../../src/artifacts/store.ts";
import { keepFile } from "../../src/browser/downloads.ts";
import { fileBeside } from "../../src/browser/page-server.ts";
import { PageStorage } from "../../src/browser/page-storage.ts";
import { allowedHost, contentPolicy, LIBRARY_HOSTS } from "../../src/browser/policy.ts";
import { browserDocument, pageDocument } from "../../src/documents/document.ts";
import { completeDocument } from "../../src/documents/html.ts";

test("a page reaches the library hosts over https and nothing else", () => {
  assert.ok(allowedHost("https://cdn.jsdelivr.net/npm/d3@7", true));
  assert.ok(allowedHost("https://fonts.gstatic.com/s/inter.woff2", true));
  for (const address of [
    "http://cdn.jsdelivr.net/npm/d3@7",
    "https://cdn.jsdelivr.net:8443/x",
    "https://user@unpkg.com/x",
    "https://cdn.jsdelivr.net.example.com/x",
    "https://example.com/",
    "http://127.0.0.1:9/",
    "file:///etc/passwd",
    "not an address",
  ])
    assert.equal(allowedHost(address, true), false, address);
  assert.equal(
    allowedHost("https://cdn.jsdelivr.net/npm/d3@7", false),
    false,
    "without libraries there is no network at all",
  );
});

test("the policy names the library hosts only while they are allowed, and never lets a page post a form", () => {
  const open = contentPolicy(true),
    closed = contentPolicy(false);
  for (const host of LIBRARY_HOSTS) {
    assert.ok(open.includes(`https://${host}`));
    assert.ok(!closed.includes(host));
  }
  for (const policy of [open, closed]) {
    assert.match(policy, /default-src 'self'/);
    assert.match(policy, /form-action 'none'/);
    assert.match(policy, /object-src 'none'/);
  }
});

test("a fragment becomes a page, and a whole page only gains a missing character set", () => {
  const page = completeDocument("<h1>Zähler</h1>", "A <b> & c");
  assert.match(page, /^<!doctype html>/);
  assert.match(page, /<meta charset="utf-8">/);
  assert.match(page, /<title>A &lt;b&gt; &amp; c<\/title>/);
  assert.ok(page.includes("<h1>Zähler</h1>"));
  const whole = '<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body></body></html>';
  assert.equal(completeDocument(whole, "x"), whole);
  assert.equal(
    completeDocument("<!doctype html><html><head><title>x</title></head></html>", "x"),
    '<!doctype html><html><head><meta charset="utf-8"><title>x</title></head></html>',
  );
  assert.equal(completeDocument("<!doctype html><p>x", "x"), '<!doctype html><meta charset="utf-8"><p>x');
  assert.match(completeDocument("<header>x</header>", "x"), /<body>\n<header>/, "a header is not a head");
  assert.equal(completeDocument("<title>x</title><body><p>x", "x"), '<meta charset="utf-8"><title>x</title><body><p>x');
  // What only looks like a document, or like a character set, inside one.
  for (const part of [
    '<script>const start = "<html><head><body>";</script>',
    "<textarea><!doctype html><body></textarea>",
    '<iframe srcdoc="<html><body>x</body></html>"></iframe>',
    "<!-- <html> -->",
    "<p>1 < 2",
  ]) {
    assert.ok(completeDocument(part, "x").includes(`<body>\n${part}\n</body>`), part);
  }
  assert.match(
    completeDocument('<html><script>const meta = "<meta charset=x>";</script></html>', "x"),
    /^<html><meta charset="utf-8"><script>/,
  );
});

test("a page loads files beside it, never hidden ones or ones outside its folder", async (t) => {
  const root = folder(t),
    site = join(root, "site");
  mkdirSync(join(site, "data"), { recursive: true });
  writeFileSync(join(site, "page.html"), "<p>");
  writeFileSync(join(site, "data", "a b.json"), "{}");
  writeFileSync(join(site, ".env"), "SECRET");
  writeFileSync(join(root, "outside.txt"), "SECRET");
  symlinkSync(join(root, "outside.txt"), join(site, "link.txt"));
  const page = join(site, "page.html");
  assert.equal(await fileBeside(page, "/data/a%20b.json"), join(site, "data", "a b.json"));
  for (const path of [
    "/.env",
    "/../outside.txt",
    "/%2e%2e/outside.txt",
    "/link.txt",
    "/data",
    "/missing.js",
    "/%",
    "/a%00b",
  ])
    assert.equal(await fileBeside(page, path), undefined, path);
  mkdirSync(join(site, ".git"));
  writeFileSync(join(site, ".git", "token"), "T");
  symlinkSync(join(site, ".git"), join(site, "g"));
  symlinkSync(join(site, ".env"), join(site, "config"));
  for (const path of ["/g/token", "/config"])
    assert.equal(await fileBeside(page, path), undefined, `${path} leads to a hidden file`);
  writeFileSync(join(site, "100%.csv"), "a");
  assert.equal(await fileBeside(page, "/100%.csv"), join(site, "100%.csv"));
});

test("a saved file takes a free name and stays in its folder", async (t) => {
  const root = folder(t),
    downloads = join(root, "Downloads");
  mkdirSync(downloads);
  const save = async (suggested, text = suggested) => {
    writeFileSync(join(root, "arrived"), text);
    return basename(await keepFile(join(root, "arrived"), downloads, suggested));
  };
  assert.equal(await save("report.csv", "one"), "report.csv");
  assert.equal(await save("report.csv", "two"), "report (1).csv");
  assert.equal(await save("report.csv", "three"), "report (2).csv");
  assert.deepEqual(
    ["report.csv", "report (1).csv", "report (2).csv"].map((name) => readFileSync(join(downloads, name), "utf8")),
    ["one", "two", "three"],
  );
  if (process.platform === "darwin")
    assert.match(
      execFileSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", join(downloads, "report (1).csv")], {
        encoding: "utf8",
      }),
      /^0081;[0-9a-f]{8};Pi;$/m,
      "macOS knows it was downloaded",
    );
  symlinkSync(join(root, "elsewhere"), join(downloads, "link.txt"));
  assert.equal(await save("link.txt"), "link (1).txt", "a link is not followed");
  for (const [suggested, name] of [
    ["../../.zshrc", "zshrc"],
    [".env", "env"],
    ["a/b\\c:d.txt", "a_b_c_d.txt"],
    ["", "download"],
    ["..", "download (1)"],
    ["x\u0000\n.html", "x_.html"],
    ["a\u009b31m\u202egpj.command", "a_31m_gpj.command"],
    ["Übersicht 周报.csv", "Übersicht 周报.csv"],
  ])
    assert.equal(await save(suggested), name);
  assert.ok((await save(`${"周".repeat(300)}.csv`)).endsWith("周.csv"));
  assert.deepEqual(readdirSync(root).sort(), ["Downloads"]);
});

test("drawings and Markdown are shown as pages", async (t) => {
  const root = folder(t);
  writeFileSync(
    join(root, "a.svg"),
    '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>',
  );
  writeFileSync(join(root, "a.md"), "# Report\n\nEnergy $E=mc^2$.");
  const { html: drawing } = await pageDocument(join(root, "a.svg"));
  assert.match(drawing, /<svg xmlns/);
  assert.doesNotMatch(drawing, /<\?xml/);
  const { html: report } = await pageDocument(join(root, "a.md"));
  assert.match(report, /<h1[^>]*>Report<\/h1>/);
  assert.match(report, /class="katex"/);
});

test("in the user's browser a page that sends to the chat copies instead, and keeps its folder", async (t) => {
  const root = folder(t),
    page = join(root, "a.html");
  writeFileSync(page, '<!doctype html><head></head><button onclick="artifact.send(1)">');
  const copy = await browserDocument(page);
  assert.ok(
    copy.indexOf("navigator.clipboard.writeText") < copy.indexOf("artifact.send(1)"),
    "defined before the page uses it",
  );
  assert.match(copy, /<base href="file:\/\/.*a\.html">/);
  writeFileSync(page, '<!doctype html><script>const start = "<head></head>"; artifact.send(start);</script>');
  assert.ok(
    (await browserDocument(page)).endsWith(
      '<!doctype html><script>const start = "<head></head>"; artifact.send(start);</script>',
    ),
    "a string that holds a page stays as it is",
  );
  writeFileSync(page, "<!doctype html><p>plain");
  assert.equal(await browserDocument(page), undefined, "any other page opens as the file it is");
});

test("a damaged state file does not prevent a page from opening", (t) => {
  const path = join(folder(t), "state.json");
  const storage = new PageStorage(path);
  assert.deepEqual(storage.read(), {});
  for (const [text, state] of [
    ['{"a":"1","b":2}', { a: "1" }],
    ["[1]", {}],
    ["nonsense", {}],
  ]) {
    writeFileSync(path, text);
    assert.deepEqual(storage.read(), state);
  }
});

test("artifacts are files named after their title, one folder per session", async (t) => {
  assert.equal(artifactName("Deploy failures: by service!"), "deploy-failures-by-service.html");
  assert.equal(artifactName("部署检查 2"), "部署检查-2.html");
  assert.equal(artifactName("../../etc"), "etc.html");
  assert.equal(artifactName("!!!"), "artifact.html");
  assert.ok([...artifactName("x".repeat(500))].length < 70);
  const agent = folder(t);
  assert.equal(countFiles(sessionFolders(agent)), 0);
  const branch = [];
  const session = { getSessionId: () => "session/1", getBranch: () => branch };
  const file = await artifactFile(agent, session, "Board");
  assert.equal(file, join(agent, "pi-rich-content", "artifacts", "session_1", "board.html"));
  await saveArtifact(file, { title: "Board", html: "<p>1" });
  const details = { title: "Board", path: file, generated: true };
  branch.push({ type: "message", message: { role: "toolResult", toolName: "artifact", details } });
  await saveArtifact(await artifactFile(agent, session, "Board"), { title: "Board", html: "<p>2" });
  assert.equal(countFiles(sessionFolders(agent)), 1, "the same title replaces the page");
});

test("a local artifact path may be a web page, a document or a folder", async (t) => {
  const root = folder(t);
  writeFileSync(join(root, "page.html"), "<p>");
  writeFileSync(join(root, "data.csv"), "a");
  assert.equal(await shownFile("page.html", root), join(root, "page.html"));
  await assert.rejects(shownFile("missing.html", root), /There is no file at .*missing\.html/);
  assert.equal(await shownFile(".", root), root);
  assert.equal(await shownFile("data.csv", root), join(root, "data.csv"));
  writeFileSync(join(root, "data.bin"), Buffer.of(0));
  await assert.rejects(shownFile("data.bin", root), /no reader/);
  await assert.rejects(shownFile("//server/page.html", root), /local file/);
});
