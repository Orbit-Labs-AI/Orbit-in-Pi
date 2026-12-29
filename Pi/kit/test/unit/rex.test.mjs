import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { RexClient } from "../../src/rex/client.ts";
import { sideOf } from "../../src/rex/layout.ts";
import { SideStrip } from "../../src/rex/strip.ts";

const KEY = Symbol.for("orbit.rex.side-strip.v1");

function session(t, options) {
  delete globalThis[KEY];
  t.after(() => delete globalThis[KEY]);
  const rex = new FakeRex(options);
  const client = new RexClient({ exec: rex.exec(), block: rex.self });
  return { rex, client, strip: new SideStrip(client), program: (label) => ({ label, command: ["true"] }) };
}

test("the panes of several packages form one strip beside Pi, each with an equal share", async (t) => {
  const { rex, client, program } = session(t);
  for (const label of ["metrics", "tasks", "swarm"]) await new SideStrip(client).open(program(label));
  assert.equal(rex.picture, "pi | ((metrics / tasks) / swarm)");
  assert.deepEqual(rex.shares, { pi: 0.6, metrics: 0.13, tasks: 0.13, swarm: 0.13 });
  assert.equal(rex.state.focused, FakeRex.PI, "the user goes on typing in Pi");
});

test("the page gets two rows for each row of a task, whichever opens first", async (t) => {
  for (const roles of [
    ["viewer", "task"],
    ["task", "viewer"],
  ]) {
    const { rex, client, program } = session(t);
    for (const role of roles) await new SideStrip(client).open({ ...program(role), role });
    assert.deepEqual(rex.shares, { pi: 0.6, viewer: 0.27, task: 0.13 });
  }
  const { rex, strip, program } = session(t, { size: { columns: 70, rows: 40 } });
  for (const role of ["task", "viewer"]) await strip.open({ ...program(role), role });
  assert.deepEqual(rex.shares, { pi: 0.6, viewer: 0.2, task: 0.2 }, "only heights change");
});

test("adding and closing another pane respects a divider the user moved between a page and a task", async (t) => {
  const { rex, client, program, strip } = session(t);
  const viewer = await strip.open({ ...program("page"), role: "viewer" });
  const task = await strip.open({ ...program("log"), role: "task" });
  await client.resize({ before_block_id: viewer, after_block_id: task, direction: "vertical", ratio: 0.75 });
  const third = await strip.open(program("other"));
  assert.equal(rex.state.layout.split.after.split.before.split.ratio, 0.75);
  await strip.close(third);
  assert.deepEqual(rex.shares, { pi: 0.6, page: 0.3, log: 0.1 });
});

test("in a narrow window the strip lies below Pi and grows sideways", async (t) => {
  const { rex, strip, program } = session(t, { size: { columns: 100, rows: 60 } });
  await strip.open(program("a"));
  await strip.open(program("b"));
  assert.equal(rex.picture, "pi / (a | b)");
});

test("the first pane goes where the user wants it, and its share can be changed while others share its side", async (t) => {
  const { rex, strip, program } = session(t);
  const pane = await strip.open(program("metrics"), { side: "left", share: 0.3 });
  assert.equal(rex.picture, "metrics | pi");
  assert.deepEqual(rex.shares, { metrics: 0.3, pi: 0.7 });
  await strip.open(program("tasks"), { side: "below", share: 0.5 });
  assert.equal(rex.picture, "(metrics / tasks) | pi", "a second pane joins the strip whatever its own setting says");
  assert.equal(await strip.resize(pane, 0.5), true);
  assert.equal(rex.shares.pi, 0.5);
  assert.equal(await strip.resize("block:gone", 0.5), false);
});

test("a pane the user closed is forgotten, one from before a reload is taken in, and Pi's own is never closed", async (t) => {
  const { rex, client, strip, program } = session(t);
  const first = await strip.open(program("a"));
  rex.drop(first);
  assert.deepEqual(strip.panes(await client.view()), []);
  const second = await strip.open(program("b"));
  delete globalThis[KEY];
  strip.adopt([second]);
  await strip.open(program("c"));
  assert.equal(rex.picture, "pi | (b / c)");
  assert.deepEqual(
    [await strip.close(second), await strip.close(second), await client.close(FakeRex.PI)],
    [true, false, false],
  );
  assert.equal(rex.picture, "pi | c");
});

test("a program starts with the bare variables of Rex, or with those of the user's shell when it needs them", async (t) => {
  const { rex, strip, program } = session(t);
  await strip.open(program("metrics"));
  await strip.open({ ...program("aside"), inShell: true });
  const started = Object.values(rex.state.programs).map(({ interactive, label, login, shell }) => ({
    label,
    interactive,
    login,
    shell,
  }));
  assert.deepEqual(started, [
    // Without `login`, Rex puts /usr/bin/login and a bash before the program, and no resume rule recognizes it.
    { label: "metrics", interactive: undefined, login: false, shell: "none" },
    { label: "aside", interactive: true, login: undefined, shell: undefined },
  ]);
});

test("no call can start a Rex server: while Rex stops, a second one would take over its sessions", async (t) => {
  const { rex, strip, program } = session(t);
  const run = rex.exec();
  const calls = [];
  const client = new RexClient({
    block: rex.self,
    exec: async (binary, args) => {
      calls.push(args);
      return run(binary, args);
    },
  });
  const pane = await new SideStrip(client).open(program("metrics"));
  await client.focus(pane);
  await client.size();
  await strip.close(pane);
  await client.run(["open", "https://example.org"]).catch(() => undefined);
  await assert.rejects(client.run(["block", "inspect", "block:gone"]), /^Error: rex block inspect block:gone: /);
  assert.ok(calls.length >= 6);
  for (const [flag, ...args] of calls) assert.equal(flag, "--autostart=false", args.join(" "));
});

test("layout changes run one at a time, also behind one that failed", async (t) => {
  const { rex, strip, program } = session(t);
  const opened = [
    strip.exclusively(() => strip.open(program("a"))),
    strip.exclusively(async () => {
      throw new Error("no");
    }),
    strip.exclusively(() => strip.open(program("b"))),
  ];
  await assert.rejects(opened[1], /no/);
  await Promise.all([opened[0], opened[2]]);
  assert.equal(rex.picture, "pi | (a / b)");
});

test("outside Rex there is no client, and an inherited pane is recognized", async (t) => {
  const { rex } = session(t);
  assert.equal(RexClient.fromEnvironment(rex.exec(), {}), undefined);
  assert.equal(await RexClient.fromEnvironment(rex.exec(), { REX_BLOCK: FakeRex.PI }).current(), true);
  assert.equal(await RexClient.fromEnvironment(rex.exec(), { REX_BLOCK: "block:elsewhere" }).current(), false);
});

test("a viewer that already exited does not make the next split try another Rex binary", async (t) => {
  const { rex, program } = session(t);
  const run = rex.exec();
  const commands = [];
  const client = new RexClient({
    block: rex.self,
    exec: async (cmd, args) => {
      commands.push(cmd);
      return run(cmd, args);
    },
  });
  const strip = new SideStrip(client);
  const pane = await strip.open(program("viewer"));
  rex.drop(pane);
  assert.equal(await strip.close(pane), false);
  assert.equal(client.owns(pane), false, "a vanished last pane is forgotten just like one among several");
  await assert.rejects(client.run(["block", "inspect", pane]), /block target ".+" not found/);
  await strip.open(program("again"));
  assert.equal(rex.picture, "pi | again");
  assert.deepEqual([...new Set(commands)], ["rex"]);
});

test("the first split needs one Rex call, and closing it leaves the full space available again", async (t) => {
  const { rex, client, strip, program } = session(t);
  const viewer = await strip.open(program("viewer"), { side: "right", share: 0.5 });
  assert.equal(rex.calls.length, 1);
  assert.equal(await strip.close(viewer), true);
  await new SideStrip(client).open(program("metrics"));
  assert.deepEqual(rex.shares, { pi: 0.6, metrics: 0.4 });
});

test("the four sides give the share beside Pi, unless the pane shares its side", async (t) => {
  const { rex, client, strip, program } = session(t);
  for (const side of ["left", "above", "below", "right"]) {
    const viewer = await strip.open(program("viewer"), { side, share: 0.3 });
    const pair = side === "left" || side === "above" ? ["viewer", "pi"] : ["pi", "viewer"];
    assert.equal(rex.picture, pair.join(side === "left" || side === "right" ? " | " : " / "));
    const place = sideOf(await client.view(), viewer, client.block);
    assert.deepEqual([place.side, Number(place.share.toFixed(9))], [side, 0.3]);
    if (side !== "right") await strip.close(viewer);
  }
  const viewer = rex.panes[0];
  await new SideStrip(client).open(program("tasks"));
  assert.equal(rex.picture, "pi | (viewer / tasks)");
  assert.equal(sideOf(await client.view(), viewer, client.block), undefined, "its place was not its own");
});

test("after a restart a new pane takes the exact place of the one that is left, among others too", async (t) => {
  const { rex, strip, program } = session(t);
  const left = await strip.open(program("viewer"), { side: "left", share: 0.3 });
  await strip.open(program("tasks"));
  await strip.resize(left, 0.27);
  // Pi came back as well: it knows of no pane.
  delete globalThis[KEY];
  const { picture, shares } = rex;
  rex.restart({ [left]: { foreground: { script: "/viewer" } } });
  const block = await strip.replace(left, program("viewer"), "/viewer");
  assert.notEqual(block, left);
  assert.equal(rex.picture, picture);
  assert.deepEqual(rex.shares, shares);
  assert.equal(await strip.close(block), true, "it is one of ours like any other");
  assert.equal(rex.picture, "tasks | pi");
});

test("a Pi that is still ending when Rex is back closes none of the panes the next Pi brings back", async (t) => {
  const { rex, strip, program } = session(t);
  const forgotten = [];
  const mark = { save: () => undefined, forget: (block) => forgotten.push(block) };
  const block = await strip.open({ ...program("dashboard"), mark });
  t.after(syncBuiltinESMExports);
  t.mock.method(fs, "writeSync", () => {
    throw Object.assign(new Error("write EIO"), { code: "EIO" });
  });
  syncBuiltinESMExports();
  rex.state.startedAt = new Date().toISOString();
  assert.equal(await strip.close(block), false);
  const answer = rex.answer.bind(rex);
  // No server is there yet when Pi asks, and the new one is when it would close the pane.
  rex.answer = (args) => {
    if (args[0] === "whoami") throw new Error("no Rex server is running");
    return answer(args);
  };
  assert.equal(await strip.close(block), false);
  assert.deepEqual([rex.picture, forgotten], ["pi | dashboard", []]);
  rex.answer = answer;
  delete rex.state.startedAt;
  assert.equal(await strip.close(block), true, "a pane goes with a Pi whose own pane was closed");
});

test("a refused replacement leaves no new pane behind", async (t) => {
  const { rex, strip, program } = session(t);
  const left = await strip.open(program("waiting"));
  delete globalThis[KEY];
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => {
    if (args[1] === "close" && args[2] === left) throw new Error("still in use");
    return answer(args);
  };
  rex.restart({ [left]: { foreground: { script: "/viewer" } } });
  await assert.rejects(strip.replace(left, program("viewer"), "/viewer"), /still in use/);
  assert.equal(rex.picture, "pi | waiting");
});

test("a failure of rex names the command and what rex said", async () => {
  const answers = (result) => new RexClient({ exec: async () => result, block: FakeRex.PI, binary: "/bin/rex" });
  await assert.rejects(
    answers({ code: 1, stdout: "", stderr: "session_not_found" }).view(),
    /rex api call -s: session_not_found/,
  );
  await assert.rejects(answers({ code: 0, stdout: "", stderr: "", killed: true }).size(), /it did not answer/);
  await assert.rejects(answers({ code: 0, stdout: "oops" }).view(), /returned no JSON/);
  await assert.rejects(
    answers({ code: 0, stdout: "{}" }).open(
      { anchor: "a", direction: "vertical", side: "after", ratio: 0.5 },
      { label: "x", command: [] },
    ),
    /opened no pane/,
  );
});

test("independent packages open directly and rebalance the survivors of a close", async (t) => {
  const { rex, client, program, strip } = session(t);
  const opened = await Promise.all(["a", "b", "c"].map((label) => new SideStrip(client).open(program(label))));
  assert.deepEqual(rex.shares, { pi: 0.6, a: 0.13, b: 0.13, c: 0.13 });
  assert.equal(await strip.close(opened[0]), true);
  assert.deepEqual(rex.shares, { pi: 0.6, b: 0.2, c: 0.2 });
});
test("closing a middle pane balances its neighbors", async (t) => {
  const { rex, program, strip } = session(t);
  await strip.open(program("a"));
  const b = await strip.open(program("b"));
  await strip.open(program("c"));
  assert.equal(await strip.close(b), true);
  assert.deepEqual(rex.shares, { pi: 0.6, a: 0.2, c: 0.2 });
});
test("a busy pane stays owned until it really closes", async (t) => {
  const { rex, program, strip, client } = session(t);
  const a = await strip.open(program("a"));
  const answer = rex.answer.bind(rex);
  rex.answer = (args) => {
    if (args[1] === "close") throw new Error("busy");
    return answer(args);
  };
  assert.equal(await strip.close(a), false);
  assert.deepEqual(strip.panes(await client.view()), [a]);
  rex.answer = answer;
  assert.equal(await strip.close(a), true);
  assert.equal(client.owns(a), false);
});
test("a block the strip never adopted cannot be closed, focused or resized", async (t) => {
  const { rex, program, strip, client } = session(t);
  const block = await client.open(
    { anchor: rex.self, direction: "horizontal", side: "after", ratio: 0.5 },
    program("theirs"),
  );
  assert.equal(client.owns(block), false);
  assert.equal(await client.focus(block), false);
  assert.equal(await strip.resize(block, 0.2), false);
  assert.equal(await strip.close(block), false);
  assert.equal(await client.close(block), false);
  assert.deepEqual(rex.panes, [block]);
});
test("a broken session view cannot erase the registry", async (t) => {
  const { rex, program, strip, client } = session(t);
  const block = await strip.open(program("a"));
  const answer = rex.answer.bind(rex);
  for (const broken of [
    {},
    { windows: [{}] },
    { windows: [] },
    { windows: [{ layers: [{ layout: { split: {} } }] }] },
  ]) {
    rex.answer = () => broken;
    await assert.rejects(strip.open(program("b")), /session.view/);
    rex.answer = answer;
    assert.deepEqual(strip.panes(await client.view()), [block]);
  }
});

test("one transaction can include queued changes but cannot wait for another transaction inside it", async (t) => {
  const { strip, client, program, rex } = session(t);
  const pair = strip.exclusively(async () => {
    await assert.rejects(
      strip.exclusively(async () => {}),
      /Nested/,
    );
    await Promise.all([strip.open(program("a")), strip.open(program("b"))]);
  });
  await Promise.all([pair, new SideStrip(client).open(program("c"))]);
  assert.equal(rex.picture, "pi | ((a / b) / c)");
});

test("a transaction can combine strips loaded from different package copies", { timeout: 2000 }, async (t) => {
  const { strip, client, program, rex } = session(t);
  const { SideStrip: Other } = await import("../../src/rex/strip.ts?other-copy");
  await strip.exclusively(async () => {
    await strip.open(program("a"));
    await new Other(client).open(program("b"));
  });
  assert.equal(rex.picture, "pi | (a / b)");
});

/** Rex takes this many calls of a kind without an answer. */
function silent(rex, verb, times = 1) {
  const run = rex.exec();
  return async (program, args) =>
    args[2] === verb && times-- > 0 ? { code: 1, stdout: "", stderr: "", killed: true } : run(program, args);
}

test("a pane the user moved to another tab stays ours, and the next one opens beside Pi", async (t) => {
  const { rex, client, strip, program } = session(t);
  const [first, moved] = [await strip.open(program("a")), await strip.open(program("b"))];
  await strip.open(program("c"));
  rex.moveAway(moved);
  await strip.open(program("d"));
  assert.equal(rex.picture, "pi | ((a / c) / d)");
  assert.deepEqual(rex.shares, { pi: 0.6, a: 0.13, c: 0.13, d: 0.13 }, "the ones beside Pi share its side equally");
  assert.ok(strip.panes(await client.view()).includes(moved));
  assert.equal(await strip.close(moved), true);
  for (const block of rex.panes) rex.moveAway(block);
  await strip.open(program("e"), { side: "left", share: 0.3 });
  assert.equal(rex.picture, "e | pi", "with none beside Pi it goes where the user wants the first one");
  assert.ok(client.owns(first));
});

test("a Rex that does not answer says nothing about a pane; only Rex can say that it is gone", async (t) => {
  const { rex, strip, program } = session(t);
  const client = new RexClient({ block: rex.self, exec: silent(rex, "inspect") });
  const pane = await strip.open(program("a"));
  assert.equal(await client.exists(pane), true, "no answer");
  assert.equal(await client.exists(pane), true);
  rex.drop(pane);
  assert.equal(await client.exists(pane), false);
});
