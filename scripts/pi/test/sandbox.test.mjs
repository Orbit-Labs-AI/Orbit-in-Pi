import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { readJson, setEnv, tempDir, writeFiles } from "../testkit/files.mjs";
import { LoopbackModel } from "../testkit/model.mjs";
import { PiSandbox } from "../testkit/sandbox.mjs";
import { Terminal, TERMINAL_PLATFORM } from "../testkit/terminal.mjs";

async function probe(t) {
  const root = writeFiles(tempDir(t), {
    "probe.ts": `
 import {writeFileSync} from "node:fs";
 import {join} from "node:path";
 export default function probe(pi){
   pi.on("session_start",(_event,ctx)=>{
    writeFileSync(join(process.env.PI_CODING_AGENT_DIR,"probe.json"),JSON.stringify({guard:!!globalThis[Symbol.for("orbit.pi-test.network-guard")],options:process.env.NODE_OPTIONS}));
    if(ctx.hasUI)ctx.ui.setStatus("probe","probe complete");
   });
 }`,
  });
  setEnv(t, { NODE_OPTIONS: "--trace-warnings" });
  return PiSandbox.create(t, { extensions: [join(root, "probe.ts")] });
}

function guarded(pi) {
  const { guard, options } = readJson(join(pi.agentDir, "probe.json"));
  assert.equal(guard, true);
  assert.match(options, /^--import=file:.*guard\.mjs$/);
  assert.doesNotMatch(options, /trace-warnings/);
}

test("the model receives a long Unicode prompt intact across HTTP chunks", async (t) => {
  const model = await LoopbackModel.start(t);
  // Shift the four-byte characters by a byte so a read boundary cannot always fall between them.
  for (const prefix of ["", " "]) {
    const prompt = prefix + "🌙".repeat(32 * 1024);
    const response = await fetch(model.provider.baseUrl + "/chat/completions", {
      method: "POST",
      body: JSON.stringify({ prompt }),
    });
    await response.text();
    assert.ok(model.requests.at(-1).prompt === prompt, "a character can straddle two chunks of the request");
  }
});

test("the real JSON process stays guarded while the model receives its request", async (t) => {
  const pi = await probe(t);
  await pi.run(["--mode", "json", "Hi"]);
  assert.equal(pi.model.requests.length, 1);
  guarded(pi);
});
test("the terminal also launches Pi with only the guard preload", { skip: !TERMINAL_PLATFORM }, async (t) => {
  const pi = await probe(t);
  const ui = pi.terminal(t);
  await ui.see("probe complete");
  guarded(pi);
  await ui.exit();
});
for (const [line, expected] of [
  ["abcX", 4],
  ["界界X", 5],
  ["e\u0301X", 2],
])
  test("a click uses the terminal column in " + line, () => {
    const ui = new Terminal({});
    let captures = 0;
    ui.tmux = () => {
      captures++;
      return "header\n" + line;
    };
    const keys = [];
    ui.type = (key) => keys.push(key);
    ui.clickOn("X", 4);
    assert.deepEqual(
      keys,
      ["M", "m"].map((end) => "\x1b[<4;" + expected + ";2" + end),
    );
    assert.equal(captures, 1);
  });
