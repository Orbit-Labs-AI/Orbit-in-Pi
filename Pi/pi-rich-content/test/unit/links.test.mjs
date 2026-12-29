import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { clickTarget, openableFile } from "../../src/files/open.ts";
import { codePath, fileLink, linkTarget } from "../../src/markdown/links.ts";

const known = new Map([
  ["src/a.ts", "file:///p/src/a.ts"],
  ["src/a.ts:12", "file:///p/src/a.ts"],
  ["my file.md", "file:///p/my%20file.md"],
]);
const resolve = (href) => known.get(href);

test("web and mail addresses stay as written; only non-ASCII ones are encoded for the hyperlink", () => {
  assert.deepEqual(linkTarget("https://pi.dev", resolve), { kind: "web", url: "https://pi.dev" });
  assert.deepEqual(linkTarget("mailto:a@b.c", resolve), { kind: "web", url: "mailto:a@b.c" });
  assert.deepEqual(linkTarget("https://example.test/说明", resolve), {
    kind: "web",
    url: "https://example.test/%E8%AF%B4%E6%98%8E",
  });
});

test("a path opens what exists, tries its decoded form second and keeps its name when nothing is there", () => {
  assert.deepEqual(linkTarget("src/a.ts:12", resolve), {
    kind: "path",
    href: "src/a.ts:12",
    url: "file:///p/src/a.ts",
  });
  assert.deepEqual(linkTarget("my%20file.md", resolve), {
    kind: "path",
    href: "my file.md",
    url: "file:///p/my%20file.md",
  });
  assert.deepEqual(linkTarget("src/none.ts:4", resolve), { kind: "path", href: "src/none.ts:4", url: undefined });
  assert.deepEqual(linkTarget("#section", resolve), { kind: "path", href: "#section", url: undefined });
  assert.deepEqual(
    linkTarget("100%", resolve),
    { kind: "path", href: "100%", url: undefined },
    "a malformed escape is a name",
  );
});

test("other schemes, other machines and control characters never open, whatever the resolver says", () => {
  const everything = () => "file:///p/anything";
  for (const href of [
    "",
    "javascript:alert(1)",
    "data:text/html,x",
    "vscode://file/x",
    "file://server/share",
    "a\x1b]8;;b",
    "a\nb",
    "https://example.test/a\u202eb",
  ]) {
    assert.deepEqual(linkTarget(href, everything), { kind: "refused" }, JSON.stringify(href));
  }
  assert.equal(linkTarget("//server/share", everything).url, undefined);
  for (const href of ["a%1Bb", "a%E2%80%AEb"]) assert.equal(linkTarget(href, everything).href, href, "stays encoded");
  assert.equal(
    linkTarget("main.ts:12", everything).url,
    "file:///p/anything",
    "a file name with a line is not a scheme",
  );
});

test("code names a file only when it looks like a path and exists", () => {
  const shown = (path) => `open:${path}`;
  assert.equal(codePath("src/a.ts:12", resolve, shown), "open:/p/src/a.ts");
  let asked = 0;
  const counting = () => {
    asked++;
    return "file:///p/x";
  };
  for (const text of ["npm run build", "--flag", "value", "1.11.0", "a*b.ts", "x".repeat(600) + ".ts", ""])
    assert.equal(codePath(text, counting), undefined, text);
  assert.equal(asked, 0, "nothing else reaches the file system");
  assert.equal(codePath("文档/说明.md", counting, shown), "open:/p/x");
});

test("a click opens documents, pictures, media, text and source files and plain folders, and nothing else", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "rich-code-paths-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const linked = (name, mode = 0o644) => {
    if (name.endsWith("/")) mkdirSync(join(cwd, name));
    else {
      writeFileSync(join(cwd, name), "");
      chmodSync(join(cwd, name), mode);
    }
    return codePath(`./${name}`, (href) => fileLink(href, cwd));
  };
  for (const name of [
    "notes.md",
    "report.PDF",
    "shot.png",
    "talk.mp4",
    "logs.tar.gz",
    "main.ts",
    "tool.py",
    "build.sh",
    "app.toml",
    "LICENSE-MIT",
    "Makefile",
    ".gitignore",
    ".config/",
    "src/",
    "v1.2.3/",
  ])
    assert.equal(linked(name), pathToFileURL(join(cwd, name.replace("/", ""))).href, name);
  // What the system runs, installs, mounts or connects to; most of it needs no executable bit for that.
  for (const name of [
    "run.command",
    "setup.terminal",
    "installer.pkg",
    "disk.dmg",
    "tool.jar",
    "Main.class",
    "wifi.mobileconfig",
    "link.inetloc",
    "page.webloc",
    "start.desktop",
    "menu.shortcut",
    "lib.dylib",
    "unknown.xyz",
    "program",
    "Tool.app/",
    "Disk.sparsebundle/",
    "Screen.saver/",
    "Flow.workflow/",
  ]) {
    assert.equal(linked(name), undefined, name);
    if (!name.endsWith("/"))
      assert.equal(openableFile(join(cwd, name)), false, `${name}, with a key in the viewer either`);
  }
  assert.equal(linked("deploy.sh", 0o755), undefined, "an executable script is a program");
  assert.ok(linked("data.json", 0o755));
  assert.ok(linked("notes.txt", 0o755));
  assert.ok(linked("scan.pdf", 0o755), "a document is one, also on a disk where every file is executable");
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  t.after(() => Object.defineProperty(process, "platform", platform));
  Object.defineProperty(process, "platform", { value: "win32" });
  assert.equal(clickTarget(join(cwd, "tool.py")), undefined, "Windows runs scripts by their type");
  assert.ok(clickTarget(join(cwd, "main.ts")));
});

test("fileLink resolves against the working directory and the home folder, and drops line suffixes", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "rich-links-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "@types"));
  writeFileSync(join(cwd, "@types", "global.d.ts"), "");
  writeFileSync(join(cwd, "会議　メモ.md"), "");
  const url = pathToFileURL(join(cwd, "@types", "global.d.ts")).href;
  for (const href of ["@types/global.d.ts", "./@types/global.d.ts:3:7", "@types/global.d.ts#L3-L9"])
    assert.equal(fileLink(href, cwd), url);
  assert.equal(fileLink("会議　メモ.md", cwd), pathToFileURL(join(cwd, "会議　メモ.md")).href);
  assert.equal(fileLink("missing.ts", cwd), undefined);
  assert.equal(fileLink(":12", cwd), undefined);
  assert.equal(fileLink("~/", cwd), pathToFileURL(homedir()).href);
});
