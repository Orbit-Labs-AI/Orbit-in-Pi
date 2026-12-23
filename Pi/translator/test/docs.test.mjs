import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brokenLinks } from "../../../scripts/pi/rules/docs.mjs";
import { COMMAND, DEFAULTS, FEATURES } from "../shared/features.mjs";

for (const language of ["", ".zh-CN"]) {
  test(`README${language} shows each setting's actual default and the commands for changing it`, () => {
    const readme = readFileSync(new URL(`../README${language}.md`, import.meta.url), "utf8");
    const rows = new Map(
      [...readme.matchAll(/^\| `([\w]+)` \| `([^\x60]+)` \|/gm)].map(([, key, value]) => [key, value]),
    );
    for (const [key, value] of Object.entries(DEFAULTS)) assert.equal(rows.get(key), String(value), key);
    for (const subcommand of [...FEATURES.map(({ id }) => id), "model", "thinking", "usage", "status", "help"]) {
      assert.ok(readme.includes(`/${COMMAND} ${subcommand}`), subcommand);
    }
  });
  test(`the release notes and guides${language} link to existing pages and sections`, () => {
    for (const name of ["README", "CHANGELOG", "pi/README", "claude-code/README"]) {
      const url = new URL(`../${name}${language}.md`, import.meta.url);
      assert.deepEqual(brokenLinks(fileURLToPath(url)), [], name);
    }
  });
}
