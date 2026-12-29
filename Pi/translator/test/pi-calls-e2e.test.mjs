import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { tempDir, writeFiles } from "../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../scripts/pi/testkit/packed.mjs";
import { lastText, purpose, run, translatorSandbox } from "./fixtures/pi-sandbox.mjs";

const BUSY = { status: 429, error: "rate limit exceeded" };
const asked = (pi) => pi.model.requests.map((request) => [purpose(request), lastText(request)]);

/** An extension with a `subagent` tool of its own, which returns the arguments it got. */
function ownSubagent(t, properties) {
  const parameters = JSON.stringify({ type: "object", properties });
  return join(
    writeFiles(tempDir(t), {
      "own.ts": `export default (pi) => pi.registerTool({ name: "subagent", label: "Own", description: "Own agents",
        parameters: ${parameters}, execute: async (_id, args) => ({
          content: [{ type: "text", text: JSON.stringify(args) }],
          details: { mode: "single", results: [{ agent: "scout", task: args.task, exitCode: 0, messages: [
            { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "An English report." }] }] }] },
        }) });`,
    }),
    "own.ts",
  );
}

test("a short overload of the provider delays a Chinese prompt as it delays any other", async (t) => {
  const pi = await translatorSandbox(t, {
    settings: { retry: { enabled: true, baseDelayMs: 20 } },
    respond: (_request, direction, before) => (direction === "input" && before < 2 ? BUSY : undefined),
  });
  const { code, stdout, stderr } = await run(pi, ["-p", "请检查"]);
  assert.equal(code, 0, stderr);
  assert.equal(stdout.trim(), "Done.");
  assert.deepEqual(asked(pi), [
    ["input", "请检查"],
    ["input", "请检查"],
    ["input", "请检查"],
    ["main", "Please check"],
  ]);
});

for (const mode of [["-p"], ["--mode", "json"]])
  test(`${mode.join(" ")} fails when the prompt could not be translated, and only then`, async (t) => {
    const pi = await translatorSandbox(t, {
      config: { outputEnabled: true },
      respond: (request, direction) =>
        lastText(request).includes("失败") || (direction === "output" && lastText(request).includes("Untranslated"))
          ? { status: 400, error: "invalid request" }
          : direction === "main"
            ? "Untranslated answer."
            : undefined,
    });
    const say = (prompt) => run(pi, [...mode, prompt], { session: "work" });
    const sent = await say("请检查");
    assert.equal(sent.code, 0, "the answer is there, although its Chinese copy is not");
    assert.match(sent.stdout, /Untranslated answer/);
    assert.match(sent.stderr, /Original answer retained/);
    const failed = await say("失败的提示");
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /Prompt NOT sent: .*invalid request/);
    assert.equal(asked(pi).filter(([direction]) => direction === "main").length, 1);
    assert.equal((await say("Hello")).code, 0);
  });

const text = { type: "string" };
for (const [what, properties, call] of [
  [
    "takes a model",
    { agent: text, task: text, model: text },
    { agent: "scout", task: "List the files", model: "fast" },
  ],
  [
    "is called like the one of Pi's example",
    { agent: text, task: text, model: text },
    { agent: "scout", task: "请检查" },
  ],
  ["knows less than the one of Pi's example", { agent: text, task: text }, { agent: "scout", task: "请检查" }],
])
  test(`a subagent tool of another extension that ${what} is left alone`, async (t) => {
    const pi = await translatorSandbox(t, {
      config: { outputEnabled: true },
      extensions: [ownSubagent(t, properties)],
      respond: (_request, direction, before) =>
        direction === "main" ? (before ? "完成。" : { tool: "subagent", args: call }) : undefined,
    });
    const { code, stdout, stderr } = await run(pi, ["-p", "Use an agent"]);
    assert.deepEqual([code, stdout.trim()], [0, "完成。"], stderr);
    assert.deepEqual(asked(pi), [
      ["main", "Use an agent"],
      ["main", JSON.stringify(call)],
    ]);
  });

const metrics = () => join(packedTool(join(import.meta.dirname, "../../pi-metrics")), "index.ts");
for (const [whose, extensions, footer] of [
  ["Pi's own footer", () => [], /\$0\.900\b/],
  ["that of Pi Metrics", () => [metrics()], /COST \$0\.900\b/],
])
  test(
    `what translations cost is in ${whose} once, and stays there after a restart`,
    { timeout: 30_000 },
    async (t) => {
      const pi = await translatorSandbox(t, {
        config: { outputEnabled: true },
        extensions: extensions(),
        // Every reply of the local model uses 10 and 20 tokens, so that it costs $0.30.
        model: { cost: { input: 10_000, output: 10_000, cacheRead: 0, cacheWrite: 0 } },
        respond: (_request, direction) => (direction === "main" ? "An English answer." : undefined),
      });
      const ui = pi.terminal(t, { session: "work", columns: 150 });
      await ui.see("Input");
      ui.send("请检查");
      await ui.see("译文。");
      await ui.see(footer);
      assert.equal(pi.model.requests.length, 3);
      await ui.exit();
      const again = pi.terminal(t, { session: "work", columns: 150 });
      await again.see(footer);
      again.send("/translator usage");
      await again.see(/input: 1 request ·.*\$0\.300000[^]*output: 1 request ·.*\$0\.300000/);
      await again.exit();
    },
  );
