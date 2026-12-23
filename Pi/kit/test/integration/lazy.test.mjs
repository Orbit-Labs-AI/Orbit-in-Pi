import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { sample } from "../support/sample.mjs";

test("print, JSON and RPC sessions record startup without loading terminal renderers", async (t) => {
  const seen = [];
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (
        context.parentURL?.includes("/src/") &&
        ["./panel.ts", "./changelog-renderer.ts", "@earendil-works/pi-tui"].includes(name)
      )
        seen.push(name);
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const { PackageLifecycle } = await import("../../src/lifecycle/lifecycle.ts");
  await import("../../src/settings/commands.ts");
  const { lazy } = await import("../../src/lazy.ts");
  let loaded = false;
  lazy(async () => {
    loaded = true;
  });
  const dir = tempDir(t);
  for (const mode of ["print", "json", "rpc", "tui"]) {
    const api = recordingPi();
    const lifecycle = new PackageLifecycle(api.pi, dir, sample(dir));
    lifecycle.register(api.pi);
    await api.emit("session_start", { reason: "startup" }, recordingContext(dir, { mode }).ctx);
    if (mode === "rpc")
      await until(() => loaded, "the non-UI modules after a long-running RPC startup", { timeoutMs: 3000 });
    if (mode === "tui") assert.ok(seen.length > 0);
    else assert.deepEqual(seen, []);
  }
});

test("a first use shares the preload, including nested modules, and failures do not cancel unrelated loads", async () => {
  const { lazy, loadRest } = await import("../../src/lazy.ts");
  const calls = [];
  const get = lazy(async () => {
    calls.push("a");
    lazy(async () => {
      calls.push("b");
    });
    return 1;
  });
  const failed = lazy(async () => {
    throw Error("missing");
  });
  const first = get();
  assert.equal(first, get());
  await loadRest(0);
  assert.deepEqual(calls, ["a", "b"]);
  assert.equal(await get(), 1);
  await assert.rejects(failed(), /missing/);
});
