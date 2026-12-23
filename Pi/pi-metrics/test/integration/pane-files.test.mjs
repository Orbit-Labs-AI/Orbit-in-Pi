import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { nodeProgram, PANE_PROGRAM, ProgramFiles } from "../../src/dashboard/pane-files.ts";
import { SocketFolder } from "../../src/dashboard/socket-folder.ts";

const SOURCE = fileURLToPath(new URL("../../src", import.meta.url));
const run = (program) => spawnSync(process.execPath, [program], { encoding: "utf8" });

test("the pane's program runs where npm installs it, though Node strips no types there and an update took its files", (t) => {
  const root = tempDir(t);
  const installed = join(root, "node_modules", "@orbit-labs-ai", "pi-metrics", "src");
  cpSync(SOURCE, installed, { recursive: true, dereference: true });
  const program = join(installed, "dashboard/pane-program.ts");
  assert.match(run(program).stderr, /ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/, "what this is for");
  const files = new ProgramFiles(program);
  rmSync(installed, { recursive: true });
  const { status, stderr } = run(files.writeTo(join(root, "a folder")));
  assert.deepEqual(
    [status, stderr],
    [2, "This program shows the dashboard of a running Pi, which starts it: /metrics pane.\n"],
  );
});

test("the program needs no package, only Node and modules beside it", () => {
  const modules = PANE_PROGRAM.paths.map((file) => relative(SOURCE, file));
  assert.ok(modules.includes(join("dashboard-view", "view.ts")));
  assert.deepEqual(
    modules.filter((file) => /^(?:engine|extension|settings)/.test(file)),
    [],
    "nothing that is Pi's",
  );
});

test("imports of types load nothing, and every other relative one does", (t) => {
  const root = writeFiles(tempDir(t), {
    "a.ts":
      'import { b,\n  c } from "./b.ts";\nimport type { X } from "./types.ts";\nimport "./side.ts";\nimport { join } from "node:path";\n',
    "b.ts": 'export * from "./deep/d.ts";\nexport type { Y } from "./types.ts";\nconst text = \'import "./no.ts"\';\n',
    "side.ts": 'import { type Z } from "./b.ts";\n',
    "deep/d.ts": 'export { a } from "../a.ts";\n',
  });
  assert.deepEqual(
    new ProgramFiles(join(root, "a.ts")).paths.map((file) => relative(root, file)),
    ["a.ts", "b.ts", "side.ts", join("deep", "d.ts")],
  );
});

test("the pane runs on Pi's own Node, or on the first one on PATH when Pi is a binary of Bun", (t) => {
  assert.equal(nodeProgram({ execPath: "/usr/local/bin/node", bun: false, path: "" }), "/usr/local/bin/node");
  const root = tempDir(t);
  cpSync(process.execPath, join(root, "bin", basename(process.execPath)), { recursive: true });
  const path = ["/nowhere", join(root, "bin")].join(process.platform === "win32" ? ";" : ":");
  assert.equal(nodeProgram({ execPath: "/opt/pi", bun: true, path }), join(root, "bin", basename(process.execPath)));
  assert.equal(nodeProgram({ execPath: "/opt/pi", bun: true, path: "/nowhere" }), undefined);
});

test("the socket lies in a folder of the user's alone, by a path macOS accepts, and goes with it", (t) => {
  const folder = new SocketFolder(`/var/folders/aa/${"x".repeat(80)}/T`);
  t.after(() => folder.remove());
  assert.ok(Buffer.byteLength(folder.socket) < 104, folder.socket);
  assert.equal(statSync(folder.path).mode & 0o777, 0o700);
  SocketFolder.removeOf(join(tempDir(t), "s.sock"));
  assert.equal(existsSync(folder.path), true, "another folder is not touched");
  SocketFolder.removeOf(folder.socket);
  assert.equal(existsSync(folder.path), false);
});
