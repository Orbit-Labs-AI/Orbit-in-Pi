import assert from "node:assert/strict";
import test from "node:test";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import antigravity from "../../index.ts";
import { MockAgy } from "../support/agy.mjs";

const KEPT = Symbol.for("orbit.pi-antigravity.runtime");

for (const native of [false, true]) {
  test(`/agy completes before loading and keeps the same commands and events after loading (native ${native ? "on" : "off"})`, async (t) => {
    const dir = tempDir(t);
    const agy = new MockAgy(t);
    setEnv(t, { PI_CODING_AGENT_DIR: dir, HOME: dir, PI_OFFLINE: "1", AGY_BIN: agy.binary });
    const list = ["Personal", "Work"].map((label, index) => ({ id: "antigravity-" + (index + 1), label }));
    writeFiles(dir, {
      "pi-antigravity/config.json": { accounts: { list }, ...(native ? { commands: { native } } : {}) },
    });
    const host = recordingPi();
    const registrations = t.mock.method(host.pi, "registerCommand");
    const { ctx, record } = recordingContext(dir, { mode: "rpc", model: { provider: "other", id: "other-model" } });
    await antigravity(host.pi);
    cleanUp(t, async () => {
      await host.emit("session_shutdown", { reason: "quit" }, ctx);
      assert.equal(globalThis[KEPT], undefined);
    });
    const events = () => [...host.handlers].map(([name, listeners]) => [name, listeners.length]);
    const before = events();
    await host.emit("session_start", { reason: "startup" }, ctx);
    const { commands, providers } = host;
    const names = [...commands.keys()];
    if (native) {
      assert.ok(commands.has("swarm") && commands.has("btw") && commands.has("usage"));
      assert.deepEqual(
        (await commands.get("swarm").getArgumentCompletions("b")).map(({ value }) => value),
        ["board"],
      );
    } else assert.deepEqual(names, ["agy"]);
    const hub = commands.get("agy");
    const complete = async (input) => (await hub.getArgumentCompletions(input)).map(({ value }) => value);
    assert.ok((await complete("st")).includes("status"));
    assert.deepEqual(await complete("swarm b"), ["swarm board"]);
    const offered = await complete("");
    assert.ok(names.every((name) => name === "agy" || offered.includes(name)));
    await hub.handler("help", ctx);
    assert.match(record.notices.at(-1).message, /\/agy .*subcommand/);
    assert.deepEqual(await host.emit("input", { text: "hello", source: "interactive" }, ctx), { action: "continue" });
    assert.equal(globalThis[KEPT], undefined);
    assert.deepEqual(agy.requests(), []);
    assert.deepEqual([...providers.keys()], ["antigravity-1", "antigravity-2", "antigravity-3"]);
    for (const { id, label } of list) {
      assert.equal(providers.get(id).name, "Antigravity (AGY) · " + label);
      assert.ok(providers.get(id).oauth);
    }
    assert.deepEqual(providers.get("antigravity-3").models, []);

    await hub.handler("models", ctx);
    assert.ok(globalThis[KEPT]);
    assert.ok((await complete("set acp.mode ")).includes("set acp.mode auto"));
    assert.deepEqual(
      registrations.mock.calls.map(({ arguments: [name] }) => name),
      names,
    );
    assert.deepEqual(events(), before);
    writeFiles(dir, {
      "pi-antigravity/models-cache.json": { raw: "gemini-9-xenon\tGemini Xenon", savedAt: Date.now() },
    });
    const models = await providers.get("antigravity-2").refreshModels({ allowNetwork: false });
    assert.ok(models.some(({ id }) => id === "gemini-9-xenon"));
    await hub.handler("models", ctx);
    assert.match(record.notices.at(-1).message, /gemini-9-xenon/);
  });
}
