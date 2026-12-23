import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { needsTranslation as claudeNeedsTranslation } from "../claude-code/hooks/literals.js";
import { canReuseTranslation, protectLiterals } from "../shared/core.mjs";
import { CONTRACT, createHistory, readRecords } from "../shared/history.mjs";
import { needsTranslation, proseText } from "../shared/literals.mjs";

for (const newline of ["\n", "\r\n"]) {
  test(`same-line triple-backtick code must not swallow following prose (${JSON.stringify(newline)})`, () => {
    const chinese = `\`\`\`x\`\`\`${newline}请检查代码`;
    const english = `> \`\`\`中文\`\`\`${newline}Read the result.`;
    for (const gate of [needsTranslation, claudeNeedsTranslation]) {
      assert.equal(gate(chinese), true);
      assert.equal(gate(chinese, { output: true }), false);
      assert.equal(gate(english), false);
      assert.equal(gate(english, { output: true }), true);
    }
    assert.match(proseText(chinese), /请检查代码/);
    const protectedText = protectLiterals(english);
    assert.deepEqual(
      protectedText.state.literals.map(({ value }) => value),
      ["```中文```"],
    );
    assert.equal(protectedText.restore(protectedText.text), english);
    assert.equal(
      needsTranslation(`\`\`\`js${newline}请检查代码`),
      false,
      "A valid unclosed fence still protects its body",
    );
    assert.equal(
      needsTranslation(`~~~lang\`tag${newline}请检查代码`),
      false,
      "Tilde fences may contain backticks in the info string",
    );
  });
}

test("cache reuse checks exact source literal bytes and counts, not the translated language", () => {
  const original = "请检查 报告.md 和 ./资料/说明.md，再比较 报告.md 与 用户表_v2。";
  const translated = "Please 检查 报告.md and ./资料/说明.md, then compare 报告.md with 用户表_v2。";
  assert.equal(canReuseTranslation(original, translated), true, "Residual Han must not invalidate a finished result");
  assert.equal(canReuseTranslation(original, original), true, "Literal validation is not a semantic translation check");
  assert.equal(canReuseTranslation("请检查", "仍未翻译的新正文"), true);
  for (const invalid of [
    "",
    "   ",
    undefined,
    translated.replace("报告.md", "report.md"),
    translated.replace("./资料/说明.md", "./资料/说明.txt"),
    translated.replace("用户表_v2", "用户表_v3"),
    translated.replace("报告.md", ""),
    `${translated} 报告.md`,
  ])
    assert.equal(canReuseTranslation(original, invalid), false, String(invalid));
  const decomposed = "配置-e\u0301.json";
  assert.equal(canReuseTranslation(`请检查 ${decomposed}`, `检查 ${decomposed}`), true);
  assert.equal(
    canReuseTranslation(`请检查 ${decomposed}`, "检查 配置-é.json"),
    false,
    "Unicode normalization changes literal bytes",
  );
});

test("cache ignores non-record JSON values without discarding valid neighboring entries", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "translation-cache-shapes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "input.jsonl");
  const record = { status: "translated", original: "有效", translated: "Valid", contract: CONTRACT };
  const content = [null, false, 42, "text", [], [record], {}, record].map(JSON.stringify).join("\n") + '\n{"torn"';
  writeFileSync(path, content);
  assert.deepEqual(readRecords(path), [{}, record]);
  const history = createHistory(path);
  assert.equal(history.get("有效").translated, "Valid");
  history.put({ status: "translated", original: "后来", translated: "Later" });
  assert.equal(createHistory(path).get("后来").translated, "Later");
  assert.ok(readFileSync(path, "utf8").startsWith(content), "Recovery never rewrites the damaged journal");
});

for (const file of ["cli.mjs", "control.mjs", "import-history.mjs", "claude-code/bridge.mjs", "scripts/install.mjs"]) {
  for (const mode of ["stdin", "eval"]) {
    test(`${file} can be imported from ${mode} without executing its CLI`, () => {
      const source = `await import(${JSON.stringify(new URL(`../${file}`, import.meta.url).href)});`;
      const result = spawnSync(
        process.execPath,
        ["--input-type=module", ...(mode === "stdin" ? ["-"] : ["-e", source])],
        {
          input: mode === "stdin" ? source : undefined,
          encoding: "utf8",
          timeout: 10000,
        },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    });
  }
}
