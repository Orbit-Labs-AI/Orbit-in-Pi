import assert from "node:assert/strict";
import { once } from "node:events";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";

test("concurrent writes through a dotfile link keep both choices", async (t) => {
  const root = writeFiles(tempDir(t), {
    "real/config.json": { x: { a: false, b: false, barrier: true } },
    "alias/other": "",
  });
  symlinkSync(join(root, "real", "config.json"), join(root, "alias", "config.json"));
  const shared = new SharedArrayBuffer(4);
  await Promise.all(
    ["a", "b"].map(async (key, i) => {
      const worker = new Worker(new URL("../support/edit-worker.mjs", import.meta.url), {
        workerData: { root, shared, key, dataDir: i ? "alias" : "real" },
      });
      const [status] = await once(worker, "exit");
      assert.equal(status, 0);
    }),
  );
  const stored = readJson(join(root, "real", "config.json"));
  assert.deepEqual(stored.accounts.sort(), ["a", "b"]);
  assert.deepEqual(stored.x, { a: true, b: true, barrier: true });
});
