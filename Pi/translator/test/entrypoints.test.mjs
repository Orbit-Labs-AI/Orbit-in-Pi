import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "translation-entrypoints-"));
const alias = join(dir, "legacy hooks with spaces");
const sessions = join(dir, "empty sessions");
symlinkSync(root, alias, "dir");
mkdirSync(sessions);
writeFileSync(join(dir, "config.json"), JSON.stringify({ claudeBackend: "pi" }));
after(() => rmSync(dir, { recursive: true, force: true }));
const env = {
  ...process.env,
  TRANSLATOR_CONFIG: join(dir, "config.json"),
  TRANSLATOR_PI: fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url)),
  TRANSLATOR_DISABLE: "0",
  TRANSLATOR_NO_PERSIST: "1",
};
const run = (file, args = [], input = "") => {
  const result = spawnSync(process.execPath, [join(alias, file), ...args], {
    input,
    env,
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout, `${file} must execute when reached through a directory symlink`);
  return result.stdout;
};

test("standalone CLI translates through the legacy directory alias", () => {
  const result = JSON.parse(run("cli.mjs", ["--json"], "请检查"));
  assert.equal(result.status, "translated");
  assert.equal(result.text, "Please check");
});

test("Claude worker translates through a directory alias without losing its JSON protocol", () => {
  const result = JSON.parse(
    run(
      "claude-code/bridge.mjs",
      [],
      JSON.stringify({
        operation: "input",
        sessionId: "relocation-test",
        text: "请检查",
        modes: { appendLanguageInstruction: true },
      }),
    ),
  );
  assert.equal(result.status, "translated");
  assert.match(result.text, /^Please check\n\nUse English for intermediate reasoning/);
  assert.equal(result.data.original, "请检查");
  assert.equal(result.data.traceFile, undefined, "The isolated test must not persist private records");
});

test("global control command still executes through the compatibility alias", () => {
  assert.match(run("control.mjs", ["status"]), /Translator: Input ON/);
});

test("history importer still executes through the compatibility alias", () => {
  assert.match(run("import-history.mjs", [sessions]), /^Imported 0 existing translations/);
});
