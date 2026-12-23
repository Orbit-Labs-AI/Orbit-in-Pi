import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { answered, e2e, piWithTasks, PLUGIN, rpcMode } from "../support/pi.mjs";

const SERVE = 'return await tools.task_start({ command: "echo up; sleep 60", name: "server" })';

test(
  "installed from its package, it keeps its settings, and its uninstall stops the tasks and leaves only their records",
  e2e,
  async (t) => {
    const { pi, tasks, servers } = await piWithTasks(t, { scripts: { serve: SERVE } });
    await pi.cli(["install", packedTool(PLUGIN)]);
    const ui = pi.terminal(t, { installed: true });
    await ui.see("fixture");
    const data = join(pi.agentDir, "pi-background-task");
    ui.send("/bg set commands.aliases on");
    await ui.see("commands.aliases = on · applies after /reload");
    // Only now: Pi offers nothing for what was typed before it had started, and a command shows that it has.
    ui.type("/bg set rex.attach i");
    await ui.see("interactive", "the value is offered");
    ui.key("Tab", "Enter");
    await ui.see("rex.attach = interactive");
    const stored = { commands: { aliases: true }, rex: { attach: "interactive" }, schema: 1 };
    assert.deepEqual(readJson(join(data, "config.json")), stored);
    ui.send("/reload");
    await ui.see(/Reloaded/i);
    ui.send("/bg-tasks");
    await ui.see("No background tasks yet.");
    ui.key("Escape");
    await ui.see((view) => !view.includes("Background Tasks"), "the panel closed");
    ui.send("serve");
    await answered(ui);
    await ui.see(/^1 bg task$/m, "the running server");
    ui.send("/bg uninstall");
    await ui.see(/Uninstall Pi Background Task\?[^]*Task records in each project's/);
    ui.key("Enter");
    await ui.see((view) => !existsSync(data) && !/^1 bg task$/m.test(view), "Pi reloaded without it");
    assert.deepEqual([pi.settings.packages ?? [], servers()], [[], []]);
    assert.equal(tasks()[0].result.status, "cancelled");
    await ui.exit();
  },
);

/**
 * Puts the package where the returned function replaces it with another release, as an update does: other files, but the
 * runner and its protocol where they were.
 */
async function replaceable(pi) {
  const installed = join(pi.root, "installed");
  cpSync(packedTool(PLUGIN), installed, { recursive: true });
  await pi.cli(["install", installed]);
  return async () => {
    // What a session may not need loads a second after the start, which nothing shows.
    await delay(2_000);
    const kept = ["runner.mjs", "protocol.mjs"];
    for (const name of kept) renameSync(join(installed, "src", name), join(pi.root, name));
    rmSync(join(installed, "src"), { recursive: true });
    mkdirSync(join(installed, "src"));
    for (const name of kept) renameSync(join(pi.root, name), join(installed, "src", name));
  };
}

test("a Pi that runs on while its package is replaced keeps working with the release it started", e2e, async (t) => {
  const { pi, tasks } = await piWithTasks(t, { scripts: { serve: SERVE } });
  const replace = await replaceable(pi);
  const ui = pi.terminal(t, { installed: true });
  await ui.see("fixture");
  await replace();
  ui.send("serve");
  await ui.see(/^1 bg task$/m, "a task of the old release");
  ui.send("/bg");
  await ui.see(/Background Tasks[^]*● server/);
  ui.key("Escape");
  await ui.see((view) => !view.includes("Background Tasks"), "the panel closed");
  await ui.exit();
  assert.equal(tasks()[0].result.reason, "quit");
});

test("so does a Pi that another program runs", e2e, async (t) => {
  const { pi, tasks, servers } = await piWithTasks(t, { scripts: { serve: SERVE } });
  const replace = await replaceable(pi);
  const rpc = rpcMode(t, pi, { installed: true });
  await rpc.event("response", { type: "get_state" });
  await replace();
  await rpc.event("agent_settled", { type: "prompt", message: "serve" });
  assert.deepEqual(
    tasks().map(({ name, result }) => [name, result]),
    [["server", undefined]],
  );
  await rpc.quit();
  assert.deepEqual([tasks()[0].result.reason, servers()], ["quit", []]);
});
