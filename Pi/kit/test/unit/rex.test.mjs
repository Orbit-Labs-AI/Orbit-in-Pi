import assert from "node:assert/strict";
import test from "node:test";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { RexClient } from "../../src/rex/client.ts";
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
  const started = Object.values(rex.state.programs).map(({ interactive, label, shell }) => ({
    label,
    interactive,
    shell,
  }));
  assert.deepEqual(started, [
    { label: "metrics", interactive: undefined, shell: "none" },
    { label: "aside", interactive: true, shell: undefined },
  ]);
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

test("the first split needs one Rex call; a detached pane rejoins its peers without restarting", async (t) => {
  const { rex, client, strip, program } = session(t);
  const viewer = await strip.open(program("viewer"), { side: "right", share: 0.5 });
  assert.equal(rex.calls.length, 1);
  await strip.detach(viewer);
  assert.equal(rex.picture, "pi");
  const other = new SideStrip(client);
  await assert.rejects(other.open(viewer), /Not a detached pane/);
  await assert.rejects(strip.detach(client.block), /Not a pane/);
  await other.open(program("metrics"));
  await other.open(program("tasks"));
  await strip.open(viewer);
  assert.deepEqual(rex.shares, { pi: 0.6, metrics: 0.13, tasks: 0.13, viewer: 0.13 });
  assert.equal(rex.panes.at(-1), viewer);
  assert.equal(Object.keys(rex.state.programs).length, 3);
  await strip.detach(viewer);
  assert.equal(await other.close(viewer), false);
  assert.equal(await strip.close(viewer), true);
  assert.deepEqual(rex.state.detached, []);
});

test("a pane that is taken out says where the user had it beside Pi, and whether they were in it", async (t) => {
  const { rex, client, strip, program } = session(t);
  const viewer = await strip.open(program("viewer"), { side: "right", share: 0.5 });
  for (const side of ["left", "above", "below", "right"]) {
    await strip.detach(viewer);
    await strip.open(viewer, { side, share: 0.3 });
    const pair = side === "left" || side === "above" ? ["viewer", "pi"] : ["pi", "viewer"];
    assert.equal(rex.picture, pair.join(side === "left" || side === "right" ? " | " : " / "));
    assert.equal(rex.shares.viewer, 0.3);
    rex.state.focused = side === "above" ? viewer : FakeRex.PI;
    const { place, focused } = await strip.detach(viewer);
    assert.deepEqual([place.side, Number(place.share.toFixed(9)), focused], [side, 0.3, side === "above"]);
    await strip.open(viewer, place);
  }
  await new SideStrip(client).open(program("tasks"));
  assert.equal(rex.picture, "pi | (viewer / tasks)");
  assert.deepEqual(await strip.detach(viewer), { place: undefined, focused: false }, "its place was not its own");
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
