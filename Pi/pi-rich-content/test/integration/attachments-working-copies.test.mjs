import assert from "node:assert/strict";
import { existsSync, linkSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { artifactFile, saveArtifact, sessionFolder } from "../../src/artifacts/store.ts";
import { WorkingCopies } from "../../src/attachments/working-copies.ts";
import { referenceLine } from "../../src/messages/chips.ts";

function fixture(t) {
  const root = writeFiles(tempDir(t), {
    "one/notes.html": "first",
    "two/notes.html": "second",
    "project/local.txt": "inside",
  });
  const project = join(root, "project");
  const first = join(root, "one", "notes.html"),
    second = join(root, "two", "notes.html");
  const branch = [];
  const { ctx } = recordingContext(project, { branch });
  const { sessionManager: session } = ctx;
  const folder = join(sessionFolder(root, session.getSessionId()), "copies");
  const resume = () => new WorkingCopies(ctx, root);
  const copies = resume();
  const ask = (path, toolName = "write", guard = copies) => guard.guard({ input: { path }, toolName });
  const sent = (...items) =>
    branch.push({
      type: "message",
      message: {
        role: "user",
        content: ["Compare files", "", ...items.map((item, index) => referenceLine({ id: index + 1, ...item }))].join(
          "\n",
        ),
      },
    });
  const copyOf = (path, guard) => {
    const reply = ask(path, "edit", guard);
    assert.equal(reply?.block, true);
    const copy = /working copy at (.*?) instead\./.exec(reply.reason)?.[1];
    assert.ok(copy?.startsWith(folder + "/"), reply.reason);
    return copy;
  };
  return { root, session, project, first, second, folder, copies, sent, ask, resume, copyOf };
}

test("a document anywhere or a file outside the project gets a note and a guard; project text and folders do not", (t) => {
  const { project, first, folder, ask, sent, copies, copyOf } = fixture(t);
  const text = { kind: "file", path: join(project, "local.txt") };
  const dir = { kind: "folder", path: join(project, "..") };
  sent(text, dir);
  assert.equal(copies.note([text, dir]), undefined);
  assert.equal(ask("local.txt"), undefined);
  assert.equal(ask(dir.path), undefined);
  const refs = [
    { kind: "file", path: first },
    ...["pdf", "image", "word", "sheet", "slides", "archive", "audio", "video"].map((kind) => {
      const path = join(project, "sample." + kind);
      writeFileSync(path, kind);
      return { kind, path };
    }),
  ];
  sent(...refs);
  for (const ref of refs) assert.ok(copies.note([text, dir, ref])?.includes(folder), ref.kind);
  assert.equal(existsSync(folder), false);
  for (const ref of refs) {
    const copy = copyOf(ref.path);
    assert.equal(readFileSync(copy, "utf8"), readFileSync(ref.path, "utf8"));
    assert.equal(ask(copy), undefined);
  }
});

test("same-named originals have distinct working copies; restarts, retries and a new artifact never overwrite edits", async (t) => {
  const { root, session, first, second, folder, ask, sent, resume, copyOf } = fixture(t);
  sent({ kind: "file", path: first }, { kind: "file", path: second });
  assert.equal(ask(first, "read"), undefined);
  assert.equal(existsSync(folder), false);
  const a = copyOf(first),
    b = copyOf(second);
  assert.notEqual(a, b);
  assert.equal(readFileSync(a, "utf8"), "first");
  assert.equal(readFileSync(b, "utf8"), "second");
  writeFileSync(a, "work in progress");
  const file = await artifactFile(root, session, "Notes");
  await saveArtifact(file, { title: "Notes", html: "<p>Board" });
  assert.equal(copyOf(first), a);
  const again = resume();
  assert.equal(copyOf(second, again), b);
  assert.equal(copyOf(first, again), a);
  assert.equal(readFileSync(a, "utf8"), "work in progress");
  assert.equal(readFileSync(first, "utf8"), "first");
});

test("a failed working copy still stops the edit and can be retried", (t) => {
  const { first, folder, ask, sent, copyOf } = fixture(t);
  sent({ kind: "file", path: first });
  writeFiles(join(folder, ".."), { copies: "occupied" });
  const failed = ask(first);
  assert.equal(failed.block, true);
  assert.match(failed.reason, /could not|cannot/i);
  rmSync(folder);
  assert.equal(readFileSync(copyOf(first), "utf8"), "first");
});

test("a link, a relative path and a file URL for the same original lead back to one working copy", (t) => {
  const { project, first, folder, sent, copies, copyOf } = fixture(t);
  const alias = join(project, "alias.txt");
  symlinkSync(first, alias);
  const file = { kind: "file", path: alias };
  assert.ok(copies.note([file])?.includes(folder));
  sent(file);
  const copy = copyOf(pathToFileURL(first).href);
  assert.equal(copyOf("alias.txt"), copy);
  assert.equal(copyOf(relative(project, first)), copy);
});

test("edit and write through another hard link lead to the original's working copy", (t) => {
  const { project, first, sent, ask, copyOf } = fixture(t);
  const alias = join(project, "notes.html");
  linkSync(first, alias);
  sent({ kind: "file", path: first });
  const copy = copyOf(first);
  assert.equal(copyOf(alias), copy);
  assert.ok(ask("notes.html")?.reason.includes(copy));
});

test("an existing spelling takes priority over an alternate spelling when editing", (t) => {
  const { root, sent, ask, copyOf } = fixture(t);
  const file = join(root, "Capture d’écran 10.22.35\u202fAM.txt");
  writeFileSync(file, "original");
  sent({ kind: "file", path: file });
  const variant = file.replace("’", "'");
  assert.equal(copyOf(variant), copyOf(file));
  assert.equal(copyOf(file.replace("\u202f", " ")), copyOf(file));
  assert.equal(ask(variant), undefined, "write uses the spelling given to it");
  writeFileSync(variant, "another file");
  assert.equal(ask(variant, "edit"), undefined);
});

test("a decomposed file name and the spelling the model sees use the same working copy", (t) => {
  const { root, sent, copyOf } = fixture(t);
  const name = join(root, "résumé.txt");
  const file = name.normalize("NFD");
  writeFileSync(file, "original");
  sent({ kind: "file", path: file });
  assert.equal(copyOf(name), copyOf(file));
});

test("losing one attachment does not leave the other original unprotected", (t) => {
  const { first, second, sent, copyOf } = fixture(t);
  sent({ kind: "file", path: first }, { kind: "file", path: second });
  rmSync(second);
  assert.equal(readFileSync(copyOf(first), "utf8"), "first");
});
