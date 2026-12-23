import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sdk } from "../support/host.mjs";
import { richSession } from "../support/session.mjs";

test("a settings refresh that finishes after shutdown neither throws nor touches the next session", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "pi-rich-content-lifecycle-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const { session, errors } = await richSession(t, temp);
  const runner = session.extensionRunner;
  const original = sdk.SettingsManager.prototype.reload;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(sdk.SettingsManager.prototype, "reload", async function (...args) {
    await gate;
    return original.apply(this, args);
  });
  const refresh = runner.emit({ type: "agent_start" });
  await runner.emit({ type: "session_shutdown", reason: "reload" });
  release();
  await refresh;
  await runner.emit({ type: "session_start", reason: "reload" });
  assert.deepEqual(
    errors.map((error) => error.error ?? error.message ?? String(error)),
    [],
  );
});
