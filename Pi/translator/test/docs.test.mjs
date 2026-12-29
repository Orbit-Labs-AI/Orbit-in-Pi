import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brokenLinks } from "../../../scripts/pi/rules/docs.mjs";
import { changelogSections } from "../../kit/src/lifecycle/changelog.ts";
import { compareVersions } from "../../kit/src/lifecycle/versions.ts";
import { KEYS } from "../pi/keys.mjs";
import { COMMAND, DEFAULTS, FEATURES } from "../shared/features.mjs";
import { formatKey } from "../src/kit/keys.ts";

for (const language of ["", ".zh-CN"]) {
  test(`README${language} shows each setting's actual default and the commands for changing it`, () => {
    const readme = readFileSync(new URL(`../README${language}.md`, import.meta.url), "utf8");
    const rows = new Map(
      [...readme.matchAll(/^\| `([\w.]+)` \| `([^\x60]+)` \|/gm)].map(([, key, value]) => [key, value]),
    );
    for (const [key, value] of Object.entries(DEFAULTS)) assert.equal(rows.get(key), String(value), key);
    for (const [name, { mac, other }] of Object.entries(KEYS)) {
      assert.equal(rows.get(`keys.${name}`), `${formatKey(mac, "darwin")} · ${formatKey(other, "linux")}`, name);
    }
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
  test(`no release in the notes${language} stands below a lower version, since Pi would show it as new at every start`, () => {
    const text = readFileSync(new URL(`../CHANGELOG${language}.md`, import.meta.url), "utf8");
    const versions = changelogSections(text).map(({ version }) => version);
    assert.ok(versions.length);
    assert.deepEqual(
      versions,
      versions.toSorted((a, b) => compareVersions(b, a)),
    );
  });
}
