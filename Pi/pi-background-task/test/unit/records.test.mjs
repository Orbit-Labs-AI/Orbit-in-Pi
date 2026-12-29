import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { readJson, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { readLogChunk } from "../../src/output/log.ts";
import { othersMayWrite } from "../../src/records/guard.ts";
import { TaskStore } from "../../src/records/store.ts";
import { metaOf, plant, resultOf, TASK_A, TASK_B, taskId } from "../support/tasks.mjs";

const mode = (path) => statSync(path).mode & 0o777;
const storeIn = (project) => join(project, ".pi", "background-tasks");
const ids = (records) => records.map((record) => record.taskId).toSorted();

/** Replaces a function of node:fs, also in modules that import it by name. */
function replaceInFs(t, name, replacement) {
  t.mock.method(fs, name, replacement);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

test("a folder that ran no task gets no store; the first task creates a private one that git ignores", async (t) => {
  const project = tempDir(t);
  const store = new TaskStore(project, "run_one");
  await store.open();
  assert.equal(existsSync(join(project, ".pi")), false);
  const meta = metaOf(TASK_A, "run_one");
  const record = await store.create(meta);
  assert.deepEqual(await record.meta(), meta);
  assert.equal(readFileSync(join(store.folder, ".gitignore"), "utf8"), "*\n");
  const instances = join(store.folder, "instances");
  assert.deepEqual([store.folder, instances, record.folder].map(mode), [0o700, 0o700, 0o700]);
  assert.deepEqual([join(record.folder, "meta.json"), record.log].map(mode), [0o600, 0o600]);
  await store.remove(record);
  assert.equal(existsSync(join(instances, "run_one")), false, "an empty folder of a Pi goes with its last record");
});

test("a store of an earlier release gets its .gitignore at the next start", async (t) => {
  const project = tempDir(t);
  plant(project, "run_one", TASK_A);
  await new TaskStore(project, "run_two").open();
  assert.ok(existsSync(join(storeIn(project), ".gitignore")));
});

test("records of every Pi are found, this Pi's first, and removed one at a time", async (t) => {
  const project = tempDir(t);
  const store = new TaskStore(project, "run_own");
  await store.create(metaOf(TASK_A, "run_own"));
  const others = plant(project, "run_other", TASK_B);
  assert.deepEqual(
    [(await store.find(TASK_A)).instanceId, (await store.find(TASK_B)).instanceId],
    ["run_own", "run_other"],
  );
  assert.equal(await store.find(taskId("c")), undefined);
  await assert.rejects(store.find("../../etc"), /Invalid taskId/);
  assert.deepEqual([ids(await store.records()), ids(await store.allRecords())], [[TASK_A], [TASK_A, TASK_B]]);
  await store.removeInstance("run_own", await store.records("run_own"));
  assert.ok(existsSync((await store.find(TASK_A)).folder), "never this Pi's own records");
  await store.removeInstance("run_other", await store.records("run_other"));
  assert.equal(existsSync(others), false);
});

test("the first end that is recorded counts", async (t) => {
  const store = new TaskStore(tempDir(t), "run_one");
  const record = await store.create(metaOf(TASK_A, "run_one"));
  const end = { exitCode: 0, signal: null };
  await Promise.all(["completed", "interrupted"].map((status) => record.finish({ ...end, status })));
  const { status } = await record.result();
  await record.finish({ ...end, status: "failed" });
  assert.equal((await record.result()).status, status);
  await record.requestStop("timed_out");
  await record.requestStop("cancelled");
  assert.equal((await record.stopRequest()).reason, "timed_out");
});

test("an end is recorded also where the file system has no hard links, such as exFAT", async (t) => {
  const store = new TaskStore(tempDir(t), "run_one");
  const record = await store.create(metaOf(TASK_A, "run_one"));
  replaceInFs(t, "linkSync", () => {
    throw Object.assign(new Error("ENOTSUP: operation not supported"), { code: "ENOTSUP" });
  });
  const end = { exitCode: 0, signal: null };
  record.finish({ ...end, status: "completed" });
  assert.equal((await record.result()).status, "completed");
  assert.deepEqual(readdirSync(record.folder).toSorted(), ["meta.json", "output.log", "result.json"]);
});

test("a full disk leaves no end rather than a torn one", async (t) => {
  const store = new TaskStore(tempDir(t), "run_one");
  const record = await store.create(metaOf(TASK_A, "run_one"));
  const write = fs.writeFileSync;
  replaceInFs(t, "writeFileSync", (path, text, options) => {
    write(path, text.slice(0, 20), options);
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  });
  assert.throws(() => record.finish({ exitCode: 0, signal: null, status: "completed" }), /ENOSPC/);
  assert.deepEqual(readdirSync(record.folder).toSorted(), ["meta.json", "output.log"]);
});

test("changes to a record wait for each other, keep what another release wrote, and write only when something changed", async (t) => {
  const store = new TaskStore(tempDir(t), "run_one");
  const record = await store.create({ ...metaOf(TASK_A, "run_one"), newer: "kept" });
  const keys = Array.from({ length: 25 }, (_, n) => `k${n}`);
  await Promise.all(keys.map((key) => store.own(TASK_A).update((meta) => ({ ...meta, [key]: true }))));
  const stored = readJson(join(record.folder, "meta.json"));
  assert.deepEqual([keys.filter((key) => !(key in stored)), stored.newer], [[], "kept"]);
  const inode = statSync(join(record.folder, "meta.json")).ino;
  await record.update((meta) => meta);
  assert.equal(statSync(join(record.folder, "meta.json")).ino, inode);
});

test("a planted record cannot name another tmux server, and one in an untrusted project is not read at all", async (t) => {
  const project = tempDir(t);
  for (const [id, changes] of [
    [TASK_A, { socketName: "default" }],
    [TASK_B, { sessionName: "" }],
    [taskId("c"), { taskId: TASK_A }],
    [taskId("d"), { ownerInstanceId: "run_mine" }],
  ])
    plant(project, "run_evil", id, { meta: changes });
  plant(project, "run_evil", taskId("e"));
  const store = new TaskStore(project, "run_mine");
  const readable = await Promise.all((await store.allRecords()).map((record) => record.meta()));
  assert.deepEqual(
    readable.map((meta) => meta?.taskId),
    [undefined, undefined, undefined, undefined, taskId("e")],
  );
  const untrusted = new TaskStore(project, "run_mine", { trusted: false });
  assert.deepEqual([await untrusted.allRecords(), await untrusted.find(taskId("e"))], [[], undefined]);
});

test("a linked file or folder in the store is never followed", async (t) => {
  const project = tempDir(t);
  const secret = join(project, "secret.txt");
  writeFileSync(secret, "TOKEN");
  const evil = plant(project, "run_evil", TASK_A);
  rmSync(join(evil, TASK_A, "output.log"));
  symlinkSync(secret, join(evil, TASK_A, "output.log"));
  symlinkSync(join(evil, TASK_A), join(evil, TASK_B));
  const store = new TaskStore(project, "run_mine");
  await assert.rejects(readLogChunk(TASK_A, (await store.find(TASK_A)).log), /ELOOP/);
  assert.equal(await store.find(TASK_B), undefined);
  assert.deepEqual(ids(await store.allRecords()), [TASK_A]);
});

test("a file that is not a record of ours is an error that names it, not a task without an end", async (t) => {
  const store = new TaskStore(tempDir(t), "run_one");
  const record = await store.create(metaOf(TASK_A, "run_one"));
  const file = join(record.folder, "result.json");
  assert.equal(await record.result(), undefined);
  for (const [content, reason] of [
    ["{ truncated", /JSON/],
    [JSON.stringify({ ...resultOf(TASK_A), status: "running" }), /result\.json is not a task record/],
    [JSON.stringify({ ...resultOf(TASK_A), padding: "x".repeat(2 * 1024 * 1024) }), /larger than a task record can be/],
  ]) {
    writeFileSync(file, content);
    await assert.rejects(record.result(), reason);
  }
});

test("only a folder that others may change is refused: open to all without the sticky bit, or to a shared group", () => {
  const me = { uid: 1000, gid: 1000 };
  const cases = [
    [0o40755, 1000, me, false],
    [0o40775, 1000, me, false, "a group of this user alone (umask 002)"],
    [0o40775, 20, { uid: 501, gid: 20 }, true, "macOS's staff holds every user"],
    [0o42775, 3000, me, true, "a team's group"],
    [0o40777, 1000, me, true],
    [0o41777, 1000, me, false, "the sticky bit keeps others to their own entries"],
    [0o40777, 0, {}, false, "a system without Unix users"],
  ];
  for (const [bits, gid, ids, refused, why] of cases)
    assert.equal(othersMayWrite({ mode: bits, gid }, ids), refused, why);
});

test("a store this user left open is closed; a linked one or one in a folder open to all is refused", async (t) => {
  const open = tempDir(t);
  plant(open, "run_one", TASK_A);
  chmodSync(storeIn(open), 0o777);
  chmodSync(join(storeIn(open), "instances"), 0o775);
  await new TaskStore(open, "run_mine").open();
  assert.deepEqual([storeIn(open), join(storeIn(open), "instances")].map(mode), [0o700, 0o700]);

  const [linked, elsewhere] = [tempDir(t), tempDir(t)];
  mkdirSync(join(linked, ".pi"));
  symlinkSync(elsewhere, storeIn(linked));
  await assert.rejects(new TaskStore(linked, "run_mine").create(metaOf(TASK_A, "run_mine")), /is a link/);
  assert.equal(existsSync(join(elsewhere, "instances")), false, "nothing was created through the link");

  const shared = tempDir(t);
  chmodSync(shared, 0o777);
  await assert.rejects(
    new TaskStore(shared, "run_mine").create(metaOf(TASK_A, "run_mine")),
    /can be changed by other users.*chmod go-w/,
  );
});

test("a link in the current instance path is no place for a task to write or read", async (t) => {
  const project = tempDir(t),
    elsewhere = tempDir(t);
  const root = join(storeIn(project), "instances");
  mkdirSync(root, { recursive: true });
  symlinkSync(elsewhere, join(root, "run_mine"));
  const store = new TaskStore(project, "run_mine", { trusted: false });
  await assert.rejects(store.create(metaOf(TASK_A, "run_mine")), /link|not a directory/);
  assert.deepEqual(readdirSync(elsewhere), []);
});

test("a same-instance task folder must be a directory, not a link", async (t) => {
  const project = tempDir(t),
    elsewhere = tempDir(t);
  const foreign = plant(elsewhere, "run_mine", TASK_A);
  const home = join(storeIn(project), "instances", "run_mine");
  mkdirSync(home, { recursive: true });
  symlinkSync(join(foreign, TASK_A), join(home, TASK_A));
  assert.equal(await new TaskStore(project, "run_mine").find(TASK_A), undefined);
});

test("another task's result is not accepted as the end of this task", async (t) => {
  const record = await new TaskStore(tempDir(t), "run_one").create(metaOf(TASK_A, "run_one"));
  writeFileSync(join(record.folder, "result.json"), JSON.stringify(resultOf(TASK_B)));
  await assert.rejects(record.result(), /not a task record|different task/);
});

test("unsupported schemas and non-text session variables do not qualify as tasks", async (t) => {
  const record = await new TaskStore(tempDir(t), "run_one").create(metaOf(TASK_A, "run_one"));
  for (const bad of [
    { schemaVersion: 2 },
    { runnerPid: -1 },
    { runnerPid: 1e50 },
    { sessionEnv: { PI_MODEL: 42 } },
    { timeoutSeconds: 1e100 },
  ]) {
    writeFileSync(join(record.folder, "meta.json"), JSON.stringify(metaOf(TASK_A, "run_one", bad)));
    await assert.rejects(record.meta(), /not a task record/);
  }
});

test("a named pipe where a record belongs is refused without waiting for a writer", (t) => {
  const fifo = join(tempDir(t), "meta.json");
  execFileSync("mkfifo", [fifo]);
  const source = new URL("../../src/records/files.ts", import.meta.url).href;
  const probe = `import { openOwnFile } from ${JSON.stringify(source)}; try{await openOwnFile(process.argv[1]);}catch(error){console.log(error.message);}`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", probe, fifo], {
    encoding: "utf8",
    timeout: 2000,
  });
  assert.equal(result.error, undefined);
  assert.match(result.stdout, /not a regular file/);
});
