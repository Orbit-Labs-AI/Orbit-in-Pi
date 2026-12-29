import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import test from "node:test";
import { readJson, readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { PLUGIN } from "../support/notify.mjs";

const e2e = { skip: !TERMINAL_PLATFORM && "terminal checks need macOS or Linux", timeout: 60_000 };

/** The real Pi, with a python3 that writes down what it was asked instead of running it: no notification is shown. */
async function pi(t, options = {}) {
  const sandbox = await PiSandbox.create(t, options);
  const log = join(sandbox.root, "python.jsonl");
  sandbox.program(
    "python3",
    `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`,
  );
  return { sandbox, alerts: () => readLines(log) };
}

test("Pi tells you once when a run is over, and not when you stopped it or turned alerts off", e2e, async (t) => {
  let hold = false;
  // In short steps: the model stops at the first one after Pi hung up.
  const respond = () => (hold ? [{ text: "Working" }, ...Array(300).fill({ wait: 100 })] : "All done.");
  const { sandbox, alerts } = await pi(t, { tools: [PLUGIN], respond });
  const ui = sandbox.terminal(t);
  await ui.see("fixture");
  assert.deepEqual(alerts(), []);
  ui.send("hello");
  await ui.see(() => alerts().length === 1, "the alert");
  const [program, ...words] = alerts()[0];
  assert.equal(basename(program), "pi_notify.py");
  assert.ok(existsSync(program), "the program is in the package");
  const title = `--title=Pi · ${basename(sandbox.project)}`;
  assert.deepEqual(words, ["--mode", "banner", "--sound", "Glass", title, "--", "Ready for input"]);
  hold = true;
  ui.send("a long one");
  await ui.see("Working");
  ui.key("Escape");
  await ui.see(/abort/i, "the stopped run");
  hold = false;
  ui.send("/notify off");
  await ui.see("Pi waits silently now.");
  ui.send("again");
  await ui.see((view) => view.split("All done.").length === 3, "the second answer");
  assert.equal(alerts().length, 1);
  ui.send("/notify set alert.mode dialog");
  await ui.see("alert.mode = dialog");
  ui.send("/notify test");
  await ui.see(/macOS was asked to notify you/);
  assert.deepEqual(alerts()[1].slice(1, 5), ["--mode", "dialog", "--timeout", "15"]);
  await ui.exit();
});

test("a print run stays silent", e2e, async (t) => {
  const { sandbox, alerts } = await pi(t, { tools: [PLUGIN] });
  const { stdout } = await sandbox.run(["-p", "hello"]);
  assert.match(stdout, /Done\./);
  assert.deepEqual(alerts(), []);
});

test("installed as a package it is set in the panel and removes itself without a trace", e2e, async (t) => {
  const { sandbox, alerts } = await pi(t);
  await sandbox.cli(["install", packedTool(PLUGIN)]);
  const ui = sandbox.terminal(t, { installed: true });
  await ui.see("fixture");
  ui.send("/notify");
  await ui.see(/Pi Notify settings[^]*Alert · When Pi waits[^]*on[^]*Alert · Kind[^]*banner[^]*Alert · Sound[^]*Glass/);
  ui.key("Down", "Enter");
  await ui.see(/─ Kind ─[^]*›1 banner +now[^]*2 dialog/, "the kinds there are");
  ui.key("2");
  await ui.see(/› Alert · Kind +dialog/, "the chosen kind");
  ui.key("Escape");
  await ui.see((view) => !view.includes("Pi Notify settings"), "the panel closed");
  const data = join(sandbox.agentDir, "pi-notify");
  assert.deepEqual(readJson(join(data, "config.json")), { alert: { mode: "dialog" }, schema: 1 });
  ui.send("/notify uninstall");
  await ui.see(/Uninstall Pi Notify\?[^]*linked into your PATH stays/);
  ui.key("Enter");
  await ui.see(() => !existsSync(data) && !(sandbox.settings.packages ?? []).length, "everything is gone");
  await ui.see(/Reloaded/i);
  ui.send("hello");
  await ui.see("Done.");
  await ui.exit();
  assert.deepEqual(alerts(), []);
});
