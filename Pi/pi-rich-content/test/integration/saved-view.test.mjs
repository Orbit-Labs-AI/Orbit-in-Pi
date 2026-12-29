import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { SavedView } from "../../src/viewer/saved-view.ts";
import { sessionScope } from "../support/scope.mjs";

const ID = randomUUID();
const plans = { kind: "page", key: "page:/a/plans.html", title: "Plans", path: "/a/plans.html", generated: true };
const notes = { kind: "page", key: "page:/b/notes.md", title: "notes.md", path: "/b/notes.md", generated: false };
const pane = { place: "pane", side: "right", share: 0.42, block: "block:7" };

/** The saved view of one session, as each Pi that opens it has its own. */
function fixture(t, { saved = true, id = ID } = {}) {
  const agentDir = tempDir(t);
  const session = join(agentDir, "session.jsonl");
  if (saved) writeFileSync(session, "{}\n");
  const file = join(agentDir, "pi-rich-content", "viewer", `${ID}.json`);
  const notices = [];
  const open = (path = session) =>
    new SavedView(
      sessionScope(agentDir, {
        ui: { notify: (message) => notices.push(message) },
        context: { sessionManager: { getSessionId: () => id, getSessionFile: () => path } },
      }),
    );
  return { agentDir, file, notices, open, saved: () => (existsSync(file) ? readJson(file) : undefined) };
}

test("a session remembers its viewer exactly while something is in view", async (t) => {
  const f = fixture(t);
  const view = f.open();
  assert.equal(await view.left(), undefined);
  view.keep({ item: plans, stand: pane });
  assert.equal(f.saved().pi.pid, process.pid);
  view.moved(plans.key, { top: 0.3 });
  view.moved("page:/another.html", { top: 1 });
  assert.deepEqual(f.saved().spot, { top: 0.3 });
  view.keep({ item: plans, stand: { place: "dock", share: 0.5 } });
  assert.deepEqual(f.saved().spot, { top: 0.3 }, "moving the viewer keeps the place in the page");
  view.keep();
  assert.equal(f.saved(), undefined, "hidden or closed by the user");
  view.keep({ item: notes, stand: pane });
  assert.equal(f.saved().spot, undefined, "another page has a place of its own");
  view.end();
  assert.deepEqual(await f.open().left(), {
    key: notes.key,
    title: "notes.md",
    path: notes.path,
    stand: pane,
    spot: undefined,
  });
});

test("the next Pi claims a page before starting a viewer, also when it must wait for room", async (t) => {
  const f = fixture(t);
  const first = f.open();
  first.keep({ item: plans, stand: pane });
  first.end();
  assert.equal(f.saved().pi, undefined);
  const next = f.open();
  assert.equal((await next.left()).key, plans.key);
  assert.equal(f.saved().pi?.pid, process.pid);
  next.end();
  assert.equal(f.saved().pi, undefined);
});

test("the page of the model is known by its key alone: no file opens as one", async (t) => {
  const f = fixture(t);
  f.open().keep({ item: plans, stand: pane });
  assert.equal((await f.open().left()).path, undefined);
});

test("while another Pi has the session open, its viewer is neither opened a second time nor forgotten", async (t) => {
  const f = fixture(t);
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => other.kill("SIGKILL"));
  const record = { pi: { pid: other.pid, started: Date.now() }, key: notes.key, title: "notes.md", stand: pane };
  writeFiles(join(f.file, ".."), { [`${ID}.json`]: record });
  const second = f.open();
  assert.equal(await second.left(), undefined);
  second.keep({ item: plans, stand: pane });
  second.keep();
  assert.deepEqual(f.saved(), record);
  const { started } = record.pi;
  writeFiles(join(f.file, ".."), {
    [`${ID}.json`]: { ...record, pi: { pid: other.pid, started: started - 86_400_000 } },
  });
  assert.equal((await f.open().left())?.key, notes.key, "another process has the number of the Pi that crashed");
  writeFiles(join(f.file, ".."), { [`${ID}.json`]: record });
  other.kill("SIGKILL");
  await until(() => other.signalCode, "the other Pi crashed");
  const found = await Promise.all([f.open().left(), f.open().left()]);
  assert.deepEqual(
    found.map((left) => left?.key),
    [notes.key, undefined],
    "of two that resume it at the same moment only one opens the page",
  );
});

test("a viewer that crashes is forgotten, but one that ends with the computer is not", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [what, ends] of [
    ["crashed", () => t.mock.timers.tick(5000)],
    ["shut down", (view) => view.end()],
  ]) {
    const f = fixture(t);
    const view = f.open();
    view.keep({ item: plans, stand: pane });
    view.keep(undefined, true);
    assert.ok(f.saved());
    ends(view);
    t.mock.timers.tick(60_000);
    assert.equal(f.saved()?.key, what === "crashed" ? undefined : plans.key, what);
  }
});

test("nothing is kept of a session that nobody can resume", (t) => {
  const f = fixture(t, { saved: false });
  const view = f.open(null);
  view.keep({ item: plans, stand: pane });
  view.end();
  assert.equal(existsSync(join(f.file, "..")), false, "pi --no-session");
  const early = f.open();
  early.keep({ item: plans, stand: pane });
  assert.ok(f.saved());
  early.end();
  assert.equal(f.saved(), undefined, "Pi quit before the first message");
});

test("a saved view that is damaged or not ours opens nothing, and old ones go", async (t) => {
  const f = fixture(t);
  const folder = join(f.file, "..");
  mkdirSync(folder, { recursive: true });
  for (const record of [
    "nonsense",
    { key: notes.key, title: "x" },
    { key: notes.key, title: "x", stand: { place: "moon" } },
    { key: 1, title: "x", stand: pane },
  ]) {
    writeFiles(folder, { [`${ID}.json`]: record });
    assert.equal(await f.open().left(), undefined);
  }
  const stand = { ...pane, share: 7, side: "behind", block: "block:1; rm" };
  writeFiles(folder, { [`${ID}.json`]: { key: notes.key, title: "x", stand }, "old.json": {}, "new.json": {} });
  utimesSync(join(folder, "old.json"), new Date(0), new Date(0));
  assert.deepEqual((await f.open().left()).stand, { place: "pane" });
  await until(() => !existsSync(join(folder, "old.json")), "the old one is swept");
  assert.deepEqual(readdirSync(folder).sort(), [`${ID}.json`, "new.json"]);
});

test("the ID of a session file from elsewhere cannot lead out of the folder", (t) => {
  const f = fixture(t, { id: "../../auth" });
  f.open().keep({ item: plans, stand: pane });
  assert.deepEqual(readdirSync(join(f.file, "..")), ["______auth.json"]);
});
