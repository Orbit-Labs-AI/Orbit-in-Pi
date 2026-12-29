import assert from "node:assert/strict";
import test from "node:test";
import { writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { answered, e2e, piWithTasks } from "../support/pi.mjs";

const start = (name, command = "exec cat") =>
  `return await tools.task_start({ name: "${name}", command: "${command}", notifyOnCompletion: false })`;

test("a click opens the output, and an end stays until opened or the next prompt", e2e, async (t) => {
  const { pi } = await piWithTasks(t, {
    scripts: {
      serve: start("server", "echo listen''ing; exec cat"),
      lint: start("lint", "echo oo''ps; exit 2"),
      build: start("build", "until [ -e go ]; do sleep 0.05; done"),
    },
  });
  const ui = pi.terminal(t);
  await ui.see("fixture");
  ui.send("serve");
  await answered(ui);
  await ui.see("● server", "a task beside the input", 4000);
  ui.send("lint");
  await ui.see(/● server +× lint/);
  ui.clickOn("× lint");
  await ui.see("oops", "the failed task's output");
  ui.key("Escape");
  await ui.see((v) => !v.includes("oops") && !v.includes("× lint") && v.includes("● server"));
  ui.send("build");
  await ui.see(/● build +● server/);
  writeFiles(pi.project, { go: "" });
  await ui.see(/● server +✓ build/);
  ui.send("next");
  await ui.see((v) => v.includes("Heard: next") && !v.includes("✓ build"));
  ui.clickOn("● server");
  await ui.see("listening", "the server's output");
  ui.key("Escape");
  await ui.see((v) => !v.includes("listening"));
  await ui.exit();
});

test("in regular mode the row takes arrows only from an empty editor", e2e, async (t) => {
  const { pi } = await piWithTasks(t, { scripts: { serve: start("server", "echo listen''ing; exec cat") } });
  const ui = pi.terminal(t, { mode: "regular" });
  await ui.see("fixture");
  ui.send("serve");
  await answered(ui);
  await ui.see("● server", "a task in regular mode", 4000);
  const selected = () => /\x1b\[7m[^\n]*● server/.test(ui.ansi);
  ui.key("Down");
  await ui.see(selected, "the selected task");
  ui.key("Escape");
  await ui.see(() => !selected(), "back to the editor");
  ui.send("/model");
  await ui.see("Only showing models from configured providers", "the model picker", 5000);
  ui.key("Down", "Escape");
  await ui.see((v) => !v.includes("Only showing models from configured providers"), "the model picker received Escape");
  ui.key("Down");
  await ui.see(selected, "return to the row");
  ui.type("draft");
  await ui.see("draft");
  ui.key("Down", "Left");
  ui.type("X");
  await ui.see("drafXt");
  assert.ok(!selected());
  ui.key("C-e", "C-u", "Down", "Enter");
  await ui.see("listening", "the selected task's output");
  ui.key("Escape");
  await ui.see((v) => !v.includes("listening"));
  await ui.exit();
});

test(
  "at 24 columns the running task stays in sight, and a tap on the count reaches the twelve that ended",
  e2e,
  async (t) => {
    const many = `await tools.task_start({ name: "server", command: "exec cat", notifyOnCompletion: false });
  for (let i = 1; i <= 12; i++) await tools.task_start({
    name: "check-" + i, command: "true", notifyOnCompletion: false
  }); return "ready";`;
    const { pi } = await piWithTasks(t, { scripts: { many } });
    const ui = pi.terminal(t);
    await ui.see("fixture");
    ui.send("many");
    await ui.see((v) => v.includes("✓ check-12") && v.includes("The script said") && !v.includes("Working"));
    ui.resize(24, 30);
    await ui.see(/● server +\+12/);
    ui.clickOn("+12");
    await ui.see(/13 tasks|all project history/, "the list opened before resizing");
    ui.resize(100, 35);
    await ui.see(/all project history[^]*✓ +check-12[^]*✓ +check-1\b/, "the first and last task in the full list");
    ui.key("Escape");
    await ui.see((v) => !v.includes("all project history") && v.includes("The script said"), "back to the chat");
    await ui.exit();
  },
);
