import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { finalResponse } from "../cli.mjs";

const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));
chmodSync(fake, 0o755);
const dir = mkdtempSync(join(tmpdir(), "translator-cli-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
function run(input, args = [], env = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    input,
    encoding: "utf8",
    timeout: 5000,
    env: {
      ...process.env,
      TRANSLATOR_CONFIG: join(dir, "missing.json"),
      TRANSLATOR_PI: fake,
      TRANSLATOR_DISABLE: "0",
      ...env,
    },
  });
}

test("CLI help returns usage without reading config or starting a translator", () => {
  const result = run("请检查", ["--help"], {
    TRANSLATOR_PI: "/nonexistent",
    TRANSLATOR_CONFIG: "/nonexistent/config.json",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: node cli.mjs/);
  assert.equal(result.stderr, "");
});

test("plain CLI returns translation on stdout and preview on stderr", () => {
  const result = run("请检查 `中文.ts`");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "Please check `中文.ts`");
  assert.match(result.stderr, /Original prompt:\n请检查 `中文.ts`/);
  assert.match(result.stderr, /English translation:\nPlease check `中文.ts`/);
});

test("JSON adapter is reusable and never pollutes stdout with diagnostics", () => {
  const result = run("请检查", ["--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(JSON.parse(result.stdout).text, "Please check");
});

test("English prompts bypass the backend even if Pi is unavailable", () => {
  for (const text of ["English", "/review code", "Fix this bug, please!", "\n\n"]) {
    const result = run(text, [], { TRANSLATOR_PI: "/nonexistent" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, text);
    assert.equal(result.stderr, "");
  }
});

test("external backend errors emit NO fallback prompt, and exit nonzero", () => {
  const result = run("请检查", [], { TRANSLATOR_PI: "/nonexistent" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /NOT sent/);
});

test("JSON failures contain no submit-able text", () => {
  const result = run("请检查", ["--json"], { TRANSLATOR_PI: "/nonexistent" });
  assert.equal(result.status, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "failed");
  assert.equal(output.text, undefined);
  assert.ok(!result.stdout.includes("请检查"));
});

test("unsafe native context-only hook mode is not exposed", () => {
  const result = run("请检查", ["--hook"]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /cannot safely replace prompts/);
});

test("protocol extraction selects the final assistant message", () => {
  const response = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "OK" }] };
  assert.deepEqual(finalResponse("noise\n{}\n" + JSON.stringify({ type: "message_end", message: response })), response);
  assert.throws(() => finalResponse("{}\n"));
});
