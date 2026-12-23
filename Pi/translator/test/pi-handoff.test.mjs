import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createParentHandoff, hasHandoffAnchor, matchesHandoff } from "../pi/handoff.mjs";

const key = "TRANSLATOR_PI_HANDOFF";
test("handoffs contain hashes, isolate concurrent tasks, and match exact chain substitution without rewriting reports", (t) => {
  const old = process.env[key];
  t.after(() => {
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
  });
  const parent = createParentHandoff();
  parent.prepare("one", { mode: "single", tasks: [{ task: "Inspect the private fixture report." }] });
  parent.prepare("two", { mode: "chain", tasks: [{ task: "Read {previous}, compare {previous}; retain." }] });
  assert.ok(!/private|Inspect|Read|previous/.test(process.env[key]), "No original task text in process environment");
  const ticket = JSON.parse(process.env[key]);
  assert.equal(ticket.parent, process.pid);
  assert.equal(ticket.tasks.length, 2);
  assert.equal(matchesHandoff("Inspect the private fixture report.", ticket.tasks[0]), true);
  assert.equal(matchesHandoff("Inspect a different report.", ticket.tasks[0]), false);
  for (const report of ["中文原始报告。", "English result.\nA second paragraph.", ""]) {
    assert.equal(matchesHandoff(`Read ${report}, compare ${report}; retain.`, ticket.tasks[1]), true);
  }
  assert.equal(matchesHandoff("Read one, compare two; retain.", ticket.tasks[1]), false);
  assert.equal(matchesHandoff("Read one, compare one; replace.", ticket.tasks[1]), false);
  parent.finish("one");
  assert.equal(JSON.parse(process.env[key]).tasks.length, 1);
  parent.clear();
  assert.equal(process.env[key], undefined);
  for (const bad of [null, [], [{}], [{ length: -1, hash: "bad" }]]) assert.equal(matchesHandoff("x", bad), false);
});

test("an in-process reload keeps the child assignment captured before reinstallation", async (t) => {
  const key = Symbol.for("orbit-labs.translator.handoff");
  globalThis[key] = { owned: true };
  t.after(() => {
    delete globalThis[key];
  });
  const { childHandoff } = await import("../pi/handoff.mjs?reload");
  assert.equal(childHandoff().output({ mode: "json" }), true);
  assert.equal(childHandoff().output({ mode: "tui" }), false);
});

test("placeholder-only chain tickets cannot claim arbitrary children, including inherited legacy tickets", (t) => {
  const old = process.env[key];
  t.after(() => {
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
  });
  const parent = createParentHandoff();
  for (const task of ["{previous}", " {previous}\n", "{previous}\n{previous}"]) {
    assert.equal(hasHandoffAnchor(task, true), false);
    parent.prepare("unsafe", { mode: "chain", tasks: [{ task }] });
    assert.equal(process.env[key], undefined, "Do not publish a wildcard assignment");
    const legacy = task
      .split("{previous}")
      .map((part) => ({ length: part.length, hash: createHash("sha256").update(part).digest("hex") }));
    assert.equal(matchesHandoff(task.replaceAll("{previous}", "请检查无关任务。"), legacy), false);
  }
  parent.prepare("safe", { mode: "chain", tasks: [{ task: "Review {previous}" }, { task: "{previous}" }] });
  assert.equal(JSON.parse(process.env[key]).tasks.length, 1);
  assert.equal(matchesHandoff("Review 原始中文报告。", JSON.parse(process.env[key]).tasks[0]), true);
  parent.clear();
});
