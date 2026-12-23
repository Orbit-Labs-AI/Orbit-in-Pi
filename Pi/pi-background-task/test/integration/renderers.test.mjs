import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { recordingPi, recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir, setEnv } from "../../../../scripts/pi/testkit/files.mjs";

test("headless sessions register all six tools without importing the terminal widgets", async (t) => {
  const seen = [];
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === "@earendil-works/pi-tui" && ctx.parentURL?.includes("/pi-background-task/src/"))
        seen.push(ctx.parentURL);
      return next(specifier, ctx);
    },
  });
  t.after(() => hooks.deregister());
  const root = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: root });
  const { default: extension } = await import("../../src/extension.ts");
  for (const mode of ["print", "json", "rpc", "tui"]) {
    const api = recordingPi();
    const { ctx } = recordingContext(root, { mode });
    extension(api.pi);
    await api.emit("session_start", { reason: "startup" }, ctx);
    assert.equal(api.tools.size, 6);
    if (mode === "tui") assert.ok(seen.length > 0);
    else assert.deepEqual(seen, []);
    await api.emit("session_shutdown", { reason: "quit" }, ctx);
  }
});
