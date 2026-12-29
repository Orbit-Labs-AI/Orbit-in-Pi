import assert from "node:assert/strict";
import test from "node:test";
import { answered, e2e, piWithTasks } from "../support/pi.mjs";

test("a click on another task switches the output, and a second one or the shortcut closes it", e2e, async (t) => {
  const { pi } = await piWithTasks(t, {
    scripts: {
      start: `for (const name of ["server","worker"]) await tools.task_start({name,command:"echo output-"+name+"; exec cat"});return "ready"`,
    },
  });
  const ui = pi.terminal(t, { columns: 100, rows: 30 });
  await ui.see("fixture");
  ui.send("start");
  await answered(ui);
  await ui.see(/● worker +● server/);
  /** The panel names its task as well, above the row. */
  const tap = (name) => {
    const at = ui.rows.findLastIndex((line) => line.includes("● " + name));
    ui.click(ui.rows[at].indexOf("● " + name), at);
  };
  tap("worker");
  const output = (name) => ui.rows.some((l) => l.trim() === "output-" + name);
  await ui.see(() => output("worker"), "first output", 5000);
  assert.match(ui.rows.join("\n"), /● worker +● server/);
  tap("server");
  await ui.see(() => output("server") && !output("worker"), "second output", 5000);
  const chat = () => ui.see((v) => !output("server") && !output("worker") && v.includes("● worker"), "the chat", 5000);
  tap("server");
  await chat();
  const newest = () => ui.type(process.platform === "darwin" ? "\x1b[116;6u" : "\x1b[98;7u");
  newest();
  await ui.see(() => output("worker"), "the newest task", 5000);
  newest();
  await chat();
  await ui.exit();
});
