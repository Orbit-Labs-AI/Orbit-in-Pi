import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runBridge } from "../claude-code/bridge.mjs";
import { needsTranslation as modGate, splitLiterals as modSplit } from "../claude-code/hooks/literals.js";
import { askedParts, DEFAULTS, finishTranslation, prepareTranslation, protectLiterals } from "../shared/core.mjs";
import { readRecords } from "../shared/history.mjs";
import { needsTranslation, outputSegments, splitLiterals } from "../shared/literals.mjs";

const reply = (text) => ({ stopReason: "stop", content: [{ type: "text", text }] });
const paths = [
  "./src/组件Panel.vue",
  "C:\\项目\\My文档.md",
  "/tmp/中文Report.md",
  "../资料/report中文.json",
  "~/Documents/项目A/README.md",
  "./文件夹_v2/日本語Guide.md",
  "./中文/éclair-β.json",
  "./源码/组件Panel.vue:12:3",
];
for (const path of paths)
  test(`mixed-script resource is one opaque literal: ${path}`, () => {
    const source = `Read ${path} and preserve its exact bytes.`;
    assert.equal(needsTranslation(source), false, "Chinese in a definite resource is not Chinese instruction prose");
    assert.equal(modGate(source), false);
    assert.ok(splitLiterals(source).some((part) => part.literal && part.text === path));
    for (const output of [false, true]) {
      const text = output ? source : `请检查 ${path}，不要重命名。`;
      const masked = protectLiterals(text, { output, task: true });
      assert.ok(!masked.text.includes(path));
      assert.equal(masked.restore(masked.text), text);
      assert.deepEqual(splitLiterals(text, { output }), modSplit(text, { output }));
    }
  });

for (const path of [
  "src/中文Panel.vue",
  "C:\\项目\\组件Panel.vue",
  "docs/中文文件.md",
  "/tmp/中文Panel.vue",
  "\\\\服务器\\项目A\\README.md",
  "~/中文项目/Panel.vue",
])
  test(`Chinese output against a resource edge skips without exposing only its ASCII tail: ${path}`, () => {
    const text = `已保存${path}并完成验证。`;
    assert.equal(needsTranslation(text, { output: true }), false);
    assert.equal(modGate(text, { output: true }), false);
    assert.ok(splitLiterals(text, { output: true }).some((p) => p.literal && p.text === path));
    assert.equal(needsTranslation(text), true, "The Chinese instruction/prose is never swallowed on input");
  });

for (const text of [
  "请查看data.csv",
  "Read ./src/中文然后解释",
  "检查src/组件然后回答",
  'Read "你好" and explain.',
  "Open C:\\备份里面然后解释",
  "Read ./src/组件Panel.vue然后检查。",
  "Rename ./src/old.ts改为new.ts",
  "Move C:\\src\\old.ts改为new.ts",
  "Read ./old.md然后检查new.md",
])
  test(`ambiguous Chinese prose remains translatable: ${text}`, () => {
    assert.equal(needsTranslation(text), true);
    assert.ok(
      /\p{Script=Han}/u.test(protectLiterals(text).text),
      "Ambiguous instructions remain visible to the translator",
    );
  });

for (const warning of ["DO NOT DELETE BACKUPS.", "DO NOT DELETE the backups.", "NEVER MERGE", "STOP"]) {
  test(`uppercase English instructions remain translatable and visible: ${warning}`, () => {
    const text = `已检查。\n${warning}`;
    for (const task of [false, true]) {
      assert.equal(needsTranslation(text, { output: true, task }), true);
      assert.equal(modGate(text, { output: true, task }), true);
      assert.ok(
        protectLiterals(text, { output: true, task }).text.includes(warning),
        "Do not mask English negation/actions as acronyms",
      );
    }
  });
}

test("task previews translate short English instructions even before a long Chinese body; answer prefaces still skip", () => {
  const body = "这些内容已经是中文，不应重复翻译。".repeat(12);
  const text = `Do not deploy.\n${body}\n{previous}`;
  assert.equal(needsTranslation(text, { output: true, task: true }), true);
  const answer = `Do not deploy.\n${body}`;
  assert.equal(needsTranslation(answer, { output: true }), false);
  const prepared = prepareTranslation(text, { config: { ...DEFAULTS, outputEnabled: true }, output: true, task: true });
  const prompts = askedParts(prepared).map((part) => part.prompt);
  assert.ok(prompts.every((prompt) => !prompt.includes(body) && !prompt.includes("{previous}")));
  assert.equal(
    finishTranslation(
      prepared,
      prompts.map((prompt) => reply(prompt.replace("Do not deploy.", "不要部署。"))),
    ).text,
    text.replace("Do not deploy.", "不要部署。"),
  );
  assert.equal(
    outputSegments(text, { task: true })
      .map((part) => part.text)
      .join(""),
    text,
  );
  assert.equal(needsTranslation("请检查 {previous}。", { output: true, task: true }), false);
});

test("names, Unicode symbols, code/math, references and placeholders restore exactly over deterministic recombinations", () => {
  const values = [
    ...paths,
    "报告.md",
    "用户表_v2",
    "`Sample / 中文 → ✓ + =`",
    "$x+y≤z$",
    "\\(a→b\\)",
    "[说明](./文档/中文Panel.md)",
    "https://example.test/docs?q=1#part",
    '```ts\r\nconst 名称 = "✓";\r\n```',
  ];
  for (let i = 0; i < 100; i++) {
    const text = `请检查 ${values[i % values.length]}\r\nKeep ${values[(i * 7 + 3) % values.length]} unchanged.\n已有中文说明。`;
    for (const output of [false, true]) {
      const parts = splitLiterals(text, { output, task: true });
      assert.equal(parts.map((part) => part.text).join(""), text);
      const masked = protectLiterals(text, { output, task: true });
      assert.equal(masked.restore(masked.text), text);
      if (masked.state.literals.length) {
        const token = masked.state.literals[0].token;
        assert.throws(() => masked.restore(masked.text.replace(token, "")), /protected literals/);
        assert.throws(() => masked.restore(masked.text + token), /protected literals/);
      }
    }
  }
});

function configFixture(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "translator-task-display-"));
  const keys = ["TRANSLATOR_CONFIG", "TRANSLATOR_DISABLE", "TRANSLATOR_NO_PERSIST"];
  const saved = keys.map((key) => process.env[key]);
  process.env.TRANSLATOR_CONFIG = join(dir, "config.json");
  process.env.TRANSLATOR_DISABLE = "0";
  process.env.TRANSLATOR_NO_PERSIST = "0";
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ enabled: true, outputEnabled: false, ...overrides }));
  t.after(() => {
    keys.forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key];
      else process.env[key] = saved[i];
    });
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

for (const native of [false, true])
  test(`Claude task-display never becomes an English input-cache entry or changes submitted text (native=${native})`, async (t) => {
    const dir = configFixture(t, { appendLanguageInstruction: true });
    const text = "Read ./src/组件Panel.vue and do not edit files.";
    const request = {
      operation: "task-display",
      sessionId: "task-session",
      text,
      submitted: text,
      model: "fixture",
      source: "agent.spawn",
      display: { kind: "tool", id: "tool-english" },
      parts: true,
    };
    const translate = (prompt) =>
      prompt.replace("Read ", "阅读 ").replace(" and do not edit files.", "，不要修改文件。");
    let result = await runBridge(
      request,
      native ? {} : { complete: async (context) => reply(translate(context.messages[0].content[0].text)) },
    );
    if (native) {
      assert.equal(result.status, "prepared");
      assert.ok(result.requests.every((r) => !r.prompt.includes("组件Panel.vue")));
      result = await runBridge({
        operation: "finish",
        sessionId: request.sessionId,
        continuation: result.continuation,
        responses: result.requests.map((r) => ({
          isAnswered: true,
          text: translate(r.prompt) + "\n" + r.system.match(/__TRANSLATION_END_[a-f0-9]{32}__/)[0],
        })),
      });
    }
    assert.equal(result.status, "translated", result.error);
    assert.equal(result.text, "阅读 ./src/组件Panel.vue，不要修改文件。");
    assert.equal(result.data.original, text);
    assert.equal(result.data.submitted, text, "No language suffix on an English task");
    assert.equal(result.data.inputDisplay, true);
    assert.deepEqual(readRecords(join(dir, "history/input.jsonl")), []);
    const restored = await runBridge({ operation: "rows", sessionId: request.sessionId });
    assert.ok(restored.rows.some((row) => row.inputDisplay && row.translated === result.text && row.original === text));
    assert.deepEqual(restored.recall, []);
    const configBytes = readFileSync(join(dir, "config.json"), "utf8");
    assert.equal(JSON.parse(configBytes).outputEnabled, false, "Input previews do not toggle Output");
  });

test("Claude task-display obeys Input and the environment lock independently of Output", async (t) => {
  configFixture(t, { enabled: false, outputEnabled: true });
  const request = { operation: "task-display", sessionId: "off", text: "Inspect the report.", model: "fixture" };
  assert.equal((await runBridge(request)).status, "skipped");
  process.env.TRANSLATOR_DISABLE = "1";
  assert.equal((await runBridge({ ...request, modes: { enabled: true } })).status, "skipped");
});
