import assert from "node:assert/strict";
import test from "node:test";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { CommandHub, UsageError, notify } from "../../src/command/hub.ts";
import { sample } from "../support/sample.mjs";

function hub(ran = []) {
  return new CommandHub(
    { identity: sample("/nowhere"), about: "A sample", bare: "status", notes: () => ["Shortcuts: none"] },
    [
      { name: "status", about: "What is on", run: ({ text }) => void ran.push(["status", text]) },
      {
        name: "pane",
        takes: "open | close",
        about: "The side pane",
        complete: (words) => (words.length ? undefined : [{ word: "open", about: "Open it" }, { word: "close" }]),
        run: ({ words, text }) => void ran.push(["pane", ...words, text]),
      },
      {
        name: "fail",
        about: "Fails",
        async complete() {
          throw new Error("task list unavailable");
        },
        run: ({ text }) => {
          if (text === "unsafe") throw new Error("bad\u202efile");
          throw text ? new Error("disk full") : new UsageError("Say what.");
        },
      },
    ],
  );
}

test("a bare command runs the default, words keep their spacing in text, and names ignore case", async () => {
  const ran = [];
  const { ctx } = recordingContext("/");
  for (const input of ["", "  PANE  open   now ", "status"]) await hub(ran).run(input, ctx);
  assert.deepEqual(ran, [
    ["status", ""],
    ["pane", "open", "now", "open   now"],
    ["status", ""],
  ]);
});

test("a mistake is a hint, a failure an error, and neither reaches Pi as an exception", async () => {
  const { ctx, record, expire } = recordingContext("/");
  for (const input of ["nope", "fail", "fail hard"]) await hub().run(input, ctx);
  assert.deepEqual(
    record.notices.map(({ level }) => level),
    ["warning", "warning", "error"],
  );
  assert.match(record.notices[0].message, /Unknown subcommand "nope"\. Usage: \/sample \[status\|pane\|fail\|help\]/);
  assert.equal(record.notices[2].message, "disk full");
  expire();
  await hub().run("fail hard", ctx);
});

test("help stands in two columns where there is room, and else each description below its command", async (t) => {
  t.after(() => delete process.stdout.columns);
  const at = async (columns, mode) => {
    Object.defineProperty(process.stdout, "columns", { value: columns, configurable: true });
    const { ctx, record } = recordingContext("/", { mode });
    await hub().run("help", ctx);
    return record.notices[0].message.split("\n");
  };
  assert.ok((await at(100, "tui")).some((row) => /^  help +List every subcommand$/.test(row)));
  const narrow = await at(32, "tui");
  const below = narrow.indexOf("  help") + 1;
  assert.ok(below > 0 && /^    List every subcommand$/.test(narrow[below]), narrow.join("\n"));
  assert.ok(narrow.slice(1).every((row) => row.length <= 30));
  assert.ok(
    (await at(32, "rpc")).some((row) => /^  help +List every subcommand$/.test(row)),
    "a program wraps by itself",
  );
});

test("help and completion come from the same list", async () => {
  const { ctx, record } = recordingContext("/");
  await hub().run("help", ctx);
  assert.match(
    record.notices[0].message,
    /^Pi Sample 0\.0\.3 · \/sample <subcommand>\n +status +What is on\n +pane open \| close +The side pane\n/,
  );
  assert.match(record.notices[0].message, /Shortcuts: none$/);
  assert.deepEqual(
    (await hub().complete("p")).map(({ value }) => value),
    ["pane"],
  );
  assert.deepEqual(await hub().complete("pane o"), [{ value: "pane open", label: "open", description: "Open it" }]);
  assert.equal(await hub().complete("pane open"), null, "Enter runs a finished command");
  assert.equal(await hub().complete("status x"), null);
});

test("an alias runs its subcommand from the top level", async () => {
  const ran = [];
  const { pi, commands } = recordingPi();
  const sampleHub = hub(ran);
  sampleHub.register(pi);
  sampleHub.registerAlias(pi, "sample-pane", "pane");
  await commands.get("sample-pane").handler("close", recordingContext("/").ctx);
  assert.deepEqual(ran, [["pane", "close", "close"]]);
  assert.equal(commands.get("sample-pane").description, "The side pane");
  assert.throws(
    () =>
      new CommandHub({ identity: sample("/"), about: "", bare: "a" }, [
        { name: "a", about: "", run() {} },
        { name: "a", about: "", run() {} },
      ]),
    /two subcommands/,
  );
});

test("an error fetching completions never reaches the editor", async () => {
  assert.equal(await hub().complete("fail "), null);
});

test("file errors cannot change the direction of the command output", async () => {
  const { ctx, record } = recordingContext("/");
  await hub().run("fail unsafe", ctx);
  assert.equal(record.notices[0].message, "badfile");
});

test("direct command notices leave headless sessions alone and strip terminal controls", () => {
  const { ctx, record } = recordingContext("/");
  notify(ctx, "a\x1b[2Jb", "warning");
  assert.deepEqual(record.notices, [{ message: "ab", level: "warning" }]);
  const silent = recordingContext("/", { hasUI: false });
  notify(silent.ctx, "hidden");
  assert.deepEqual(silent.record.notices, []);
});

test("an alias completes only its own arguments, including a failing completion", async () => {
  const { pi, commands } = recordingPi();
  const sample = hub();
  sample.registerAlias(pi, "sample-pane", "pane");
  sample.registerAlias(pi, "sample-fail", "fail");
  assert.deepEqual(await commands.get("sample-pane").getArgumentCompletions("o"), [
    { value: "open", label: "open", description: "Open it" },
  ]);
  assert.equal(await commands.get("sample-fail").getArgumentCompletions(""), null);
});

test("former names expand once but never appear in help or completion", async () => {
  const { ctx, record } = recordingContext("/");
  const ran = [];
  const sampleHub = new CommandHub(
    { identity: sample("/"), about: "", bare: "pane", formerly: { old: "pane close", loop: "loop" } },
    [{ name: "pane", about: "Panes", run: ({ text }) => ran.push(text) }],
  );
  await sampleHub.run("OLD keep   spaces", ctx);
  assert.deepEqual(ran, ["close keep   spaces"]);
  assert.doesNotMatch(await sampleHub.help(80), /old/);
  assert.equal(await sampleHub.complete("o"), null);
  await sampleHub.run("loop", ctx);
  await sampleHub.run("constructor", ctx);
  assert.deepEqual(
    record.notices.map((n) => n.level),
    ["warning", "warning"],
  );
});

test("a background job can read a headless session but not a replaced context", async () => {
  const { SessionUi } = await import("../../src/session-ui.ts");
  const ui = new SessionUi();
  const { ctx, expire } = recordingContext("/work", { mode: "rpc" });
  ui.attach(ctx);
  assert.equal(
    ui.read((current) => current.cwd),
    "/work",
  );
  expire();
  assert.equal(
    ui.read((current) => current.ui),
    undefined,
  );
  assert.equal(
    ui.read((current) => current.cwd),
    undefined,
  );
  ui.attach(recordingContext("/print", { hasUI: false }).ctx);
  assert.equal(
    ui.read((current) => current.cwd),
    "/print",
  );
  ui.detach();
  assert.equal(
    ui.read((current) => current.cwd),
    undefined,
  );
});
