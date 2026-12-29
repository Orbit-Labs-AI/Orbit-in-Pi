import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { showActivity } from "../../src/activity/show.ts";
import { targetOf } from "../../src/activity/target.ts";
import { TelemetryReader } from "../../src/telemetry/reader.ts";
import { AgyData, callOf, ownTool, RUNNING, speaks, subagent } from "../support/agy-data.mjs";

const worker = (conversation_id) => ({
  conversation_id,
  role: "worker",
  phase: "RUNNING",
  model: "gemini-4-neon-high",
});
const read = callOf("read_file", { Path: "/work/src/parser.ts" });
const build = callOf("run_command", { CommandLine: "npm run build" });
const post = callOf("post_message", { text: "…" });
const START = Date.now() - 60_000;
const at = (seconds) => START + seconds * 1000;
const LONG = Array.from({ length: 60 }, (_, line) => `Line ${line + 1} of the report.`).join("\n\n");

/** Waits for what a key or a click brings; within one process that is there at once. */
const seeing = (screen) => (what) =>
  until(
    () => what.test(screen.text),
    () => `${what}\n${screen.text}`,
    { timeoutMs: 2_000 },
  );

/** A Swarm of ten on the screen of Pi, seen with `/agy activity`. */
function open(t, { about = "", columns = 100, rows = 30 } = {}) {
  initTheme("dark");
  const folder = tempDir(t);
  const [data, reader] = [new AgyData(folder), new TelemetryReader(folder)];
  t.after(() => reader.dispose());
  const names = ["parser", "history", "tests", "docs", "lexer", "queue", "bench", "types", "release-notes"];
  data.swarm("root", Object.fromEntries(names.map((name) => [name, worker(name)])), { title: "Dropped tokens" });
  data.write("root", speaks("I start the agents.", [], { at: at(1) }));
  data.write("parser", ownTool(read, { at: at(3), result: "const token = peek();\n".repeat(80) }));
  data.write("parser", ownTool(post, { at: at(5) }), ownTool(build, { at: at(9), status: RUNNING }));
  data.post(
    "root",
    { agent: "coordinator", kind: "brief", text: "@parser Find every place that drops a token.", at: at(2) },
    { agent: "parser", text: `@coordinator **Two places.**\n\n${LONG}`, at: at(5) },
  );
  const screen = new Screen(t, { columns, rows });
  const closed = showActivity(screen.ui, { crew: () => reader.readCrew("root"), reader }, about);
  return { data, screen, closed, see: seeing(screen) };
}

test("the agents lead to what each of them did, that to each text in full, and Escape the same way back", async (t) => {
  const { screen, closed, see } = open(t);
  await see(/─ Dropped tokens ─[^]*1 working · 9 waiting|─ Dropped tokens ─[^]*9 working/);
  assert.match(screen.text, /everyone +2 messages +parser: Two places\./);
  assert.match(screen.text, /parser +working +run_command \$ npm run build +gemini-4-neon-high/);
  screen.press("down", "down", "enter");
  await see(/─ parser ─/);
  assert.match(screen.text, /worker · gemini-4-neon-high · working · run_command \$ npm run build\n +Find every place/);
  assert.match(
    screen.text,
    /● {2}← coordinator +Find every[^]*✓ {2}read_file +parser\.ts[^]*● {2}→ coordinator +Two[^]*◐ {2}run_command/,
  );
  assert.doesNotMatch(screen.text, /post_message/, "its message stands there itself");
  screen.press("up", "enter");
  await see(/─ parser → coordinator ─[^]*Line 1 of the report/);
  screen.press("end");
  await see(/Line 60 of the report/);
  screen.press("escape");
  await see(/─ parser ─/);
  screen.press("up", "enter");
  await see(/─ parser · read_file ─[^]*Path +\/work\/src\/parser\.ts[^]*const token = peek/);
  screen.press("escape", "escape");
  await see(/─ Dropped tokens ─/);
  screen.press("escape");
  await closed;
});

test("a name or the number of a message leads there at once, and an unknown one is refused", async (t) => {
  const { screen, see } = open(t, { about: "#2" });
  await see(/─ parser → coordinator ─[^]*Two places/);
  screen.press("escape");
  await see(/─ Dropped tokens: everyone ─[^]*› ● {2}parser +→ coordinator/);
  const team = { members: [{ name: "Parser" }], posts: [{ seq: 2 }] };
  assert.deepEqual(targetOf("@parser", team), { agent: { name: "Parser" } });
  assert.deepEqual(targetOf("#2", team), { message: "#2" });
  assert.deepEqual(
    ["@nobody", "#3"].map((about) => targetOf(about, team)),
    [undefined, undefined],
  );
});

test("who looks at the newest goes on seeing the newest, and who reads further up keeps the place", async (t) => {
  const { data, screen, see } = open(t, { about: "@parser" });
  await see(/› ◐ {2}run_command/);
  data.post("root", { agent: "history", text: "@parser Leave the queue alone.", at: at(12) });
  await see(/› ● {2}← history +Leave the queue alone\./);
  screen.press("home");
  data.post("root", { agent: "history", text: "@all And the lexer.", at: at(14) });
  await see(/› ● {2}← coordinator[^]*And the lexer\./);
});

test("only the messages can be shown, and a search finds what was done", async (t) => {
  const { screen, see } = open(t);
  await see(/─ Dropped tokens ─/);
  screen.press("enter");
  await see(/everyone ─[^]*read_file/);
  screen.press("m");
  await see(/everyone ─[^]*→ coordinator[^]*m all steps/);
  assert.doesNotMatch(screen.text, /read_file|run_command/);
  screen.press("m", "/");
  screen.type("read_file");
  await see(/everyone ─+ 1\/1 ─/);
});

for (const [columns, rows] of [
  [32, 15],
  [40, 24],
  [60, 10],
  [160, 48],
])
  test(`at ${columns} by ${rows} every agent and the end of every text can be reached, by keys and by taps`, async (t) => {
    const { screen, see } = open(t, { columns, rows });
    await see(/─ Dropped tokens ─/);
    screen.press("end");
    await see(/› .*release/);
    screen.press("home", "down", "down");
    await see(/› .*parser/);
    screen.clickOn("◐  parser");
    await see(/─ parser ─/);
    screen.press("home", "down", "down");
    screen.press("enter");
    await see(/─ parser → c/);
    screen.press("end");
    await see(/Line 60 of the/);
    for (const row of screen.rows) assert.ok(row.length <= columns, row);
  });

test("AGY alone has its own steps, and a subagent's last words go to who started it", async (t) => {
  initTheme("dark");
  const folder = tempDir(t);
  const [data, reader] = [new AgyData(folder), new TelemetryReader(folder)];
  t.after(() => reader.dispose());
  data.write("alone", ownTool(read), speaks("It is fine.", []));
  const first = new Screen(t, { columns: 90, rows: 24 });
  void showActivity(first.ui, { crew: () => reader.readCrew("alone"), reader }, "");
  await seeing(first)(/─ AGY ─[^]*✓ {2}read_file +parser\.ts[^]*● {2}says +It is fine\./);
  first.press("enter");
  assert.match(first.text, /─ AGY says ─[^]*It is fine\./);
  data.write("root", subagent("child", { role: "Reviewer", prompt: "Check it." }));
  data.write("child", speaks("No race.", []));
  const second = new Screen(t, { columns: 90, rows: 24 });
  void showActivity(second.ui, { crew: () => reader.readCrew("root"), reader }, "@reviewer");
  await seeing(second)(/─ Reviewer ─[^]*subagent[^]*→ AGY +No race\./);
});
