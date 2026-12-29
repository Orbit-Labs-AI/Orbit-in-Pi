import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { plainTheme, recordingPi, recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir, setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import { COMPLETION_MESSAGE } from "../../src/transcript/entries.ts";
import { registerRenderers } from "../../src/transcript/render.ts";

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

test("the news of a task says how it ended and how long it took; its ID comes when the message is unfolded", async () => {
  const api = recordingPi();
  await registerRenderers(api.pi);
  const draw = (tasks, expanded = false) => {
    const component = api.renderers.get(COMPLETION_MESSAGE)({ details: { tasks } }, { expanded }, plainTheme);
    return component
      .render(60)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(1);
  };
  const [done, failed, old] = [
    { taskId: "bg_1", name: "build", status: "completed", exitCode: 0, durationMs: 100_000 },
    { taskId: "bg_2", name: "tests", status: "failed", exitCode: 1, durationMs: 12_000 },
    { taskId: "bg_3", name: "lint", status: "completed" },
  ];
  assert.deepEqual(draw([done, failed, old]), [
    "completed build · 1m 40s",
    "failed tests · exit 1 · 12s",
    "completed lint",
  ]);
  assert.deepEqual(draw([done], true), ["completed build · 1m 40s · bg_1"]);
});
