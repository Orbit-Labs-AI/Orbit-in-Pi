import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { changelogBetween, changelogSections, condensedNotes } from "../../src/lifecycle/changelog.ts";
import { fallbackModel, ProviderModels, removeReferences } from "../../src/lifecycle/model-references.ts";
import { NpmPackage, npmViewValues } from "../../src/lifecycle/npm.ts";
import { VersionLog } from "../../src/lifecycle/record.ts";
import { ownSources } from "../../src/lifecycle/sources.ts";
import { compareVersions, npmName, pinnedVersion } from "../../src/lifecycle/versions.ts";
import { CHANGELOG, RECORD, RESET_CHANGELOG, sample } from "../support/sample.mjs";

const NAME = "@orbit-labs-ai/pi-sample";

test("versions and npm sources are read the way Pi writes them", () => {
  assert.deepEqual(
    [compareVersions("0.0.10", "0.0.9"), compareVersions("0.1.0", "0.1.0"), compareVersions("0.9.9", "1.0.0")],
    [1, 0, -1],
  );
  assert.deepEqual([`npm:${NAME}@0.0.3`, `npm:${NAME}`, "../local/pi-sample"].map(npmName), [NAME, NAME, undefined]);
  assert.deepEqual([`npm:${NAME}@0.0.3`, `npm:${NAME}`].map(pinnedVersion), ["0.0.3", undefined]);
});

test("a package knows its registrations: its names, earlier ones included, and its own folder", (t) => {
  const root = tempDir(t);
  const sources = [
    { source: `npm:${NAME}@0.0.3`, scope: "user" },
    { source: "npm:@orbit/pi-sample", scope: "project" },
    { source: "npm:@orbit-labs-ai/pi-other", scope: "user" },
    { source: "../checkout", scope: "user", installedPath: root },
  ];
  assert.deepEqual(ownSources(sources, sample(root)), [sources[0], sources[1], sources[3]]);
});

test("the version log notes a first run and an upgrade, keeps what the package added, and never comes back after an uninstall", (t) => {
  const agentDir = tempDir(t);
  const log = new VersionLog(agentDir, sample("/"));
  assert.deepEqual([log.start(), log.start()], [{ firstRun: true }, { firstRun: false }]);
  writeFiles(agentDir, { "pi-sample/state.json": { ...RECORD, version: "0.0.2", ghostty: { brew: "/opt/brew" } } });
  assert.deepEqual(log.start(new Date("2026-12-02T00:00:00Z")), { firstRun: false, previous: "0.0.2" });
  assert.deepEqual(JSON.parse(readFileSync(log.file, "utf8")), {
    ...RECORD,
    ghostty: { brew: "/opt/brew" },
    previousVersion: "0.0.2",
    updatedAt: "2026-12-02T00:00:00.000Z",
  });
  writeFiles(agentDir, { "pi-sample/state.json": { schema: 2 } });
  log.update({ lastUpdateCheck: "2026-12-03T00:00:00Z" });
  assert.deepEqual([log.read(), log.checkDue()], [undefined, true]);
});

test("changelog sections and the notes between two versions are those Pi would show", () => {
  assert.deepEqual(
    changelogSections(CHANGELOG).map(({ version }) => version),
    ["0.0.5", "0.0.4", "0.0.3"],
  );
  const notes = changelogBetween(CHANGELOG, "0.0.3", "0.0.5", NAME);
  assert.match(notes, new RegExp(`^## ${NAME} 0\\.0\\.5 — 2026-12-18[^]*## ${NAME} 0\\.0\\.4 — 2026-12-17`));
  assert.doesNotMatch(notes, /0\.0\.3|Not released/);
  assert.equal(
    condensedNotes(notes).summary,
    "0.0.5 — 2026-12-18\nFixed\n- Five. A fix in five.\n0.0.4 — 2026-12-17\nAdded\n- Four.",
  );
  const long = condensedNotes(
    notes.replace("A fix in five.", "More detail. ".repeat(24)).replace("Four.", "**Four,** including the first."),
  );
  assert.equal(long.summary, "- Fixed: Five.\n- Added: Four, including the first.");
  assert.match(long.full, /Five\. More detail\.[^]*Four, including the first\./);
});

test("releases from before a version reset are older than the ones after it, although their numbers are higher", () => {
  const since = (from, to) =>
    changelogSections(changelogBetween(RESET_CHANGELOG, from, to, NAME).replaceAll(`## ${NAME} `, "## ")).map(
      ({ version }) => version,
    );
  assert.deepEqual(
    changelogSections(RESET_CHANGELOG).map(({ version }) => version),
    ["0.1.1", "0.1.0"],
  );
  assert.deepEqual(since("0.1.10", "0.1.1"), ["0.1.1", "0.1.0"]);
  assert.deepEqual(since("0.1.9", "0.1.0"), ["0.1.0"]);
  assert.deepEqual(since("0.1.0", "0.1.1"), ["0.1.1"]);
  assert.deepEqual(since("0.1.12", "0.1.1"), [], "a downgrade within the new numbers");
});

test("npm is asked through Pi's npmCommand, and answers as a value or as npm 12's array", async (t) => {
  setEnv(t, { PI_OFFLINE: undefined });
  assert.deepEqual(
    [npmViewValues('"0.0.4"\n'), npmViewValues('["0.0.9", 3]'), npmViewValues("npm ERR! 404")],
    [["0.0.4"], ["0.0.9"], []],
  );
  const calls = [];
  const exec = async (command, args, { cwd }) => (
    calls.push({ line: [command, ...args].join(" "), cwd }),
    { code: 0, stdout: '["0.0.9", "0.0.10", "beta"]' }
  );
  const npm = new NpmPackage(sample("/"), { exec, cwd: "/agent", npmCommand: () => ["mise", "exec", "--", "npm"] });
  assert.equal(await npm.latest(), "0.0.10");
  assert.deepEqual(calls, [{ line: `mise exec -- npm view ${NAME} version --json`, cwd: "/agent" }]);
  setEnv(t, { PI_OFFLINE: "1" });
  assert.equal(await npm.latest(), undefined, "offline, npm is not run");
  assert.equal(calls.length, 1);
});

test("the notes of an update come from the release's own tarball, over https only", async (t) => {
  setEnv(t, { PI_OFFLINE: undefined });
  const dir = writeFiles(tempDir(t), { "package/a.txt": "x".repeat(700), "package/CHANGELOG.md": CHANGELOG });
  execFileSync("tar", ["-czf", join(dir, "release.tgz"), "-C", dir, "package"]);
  const bytes = readFileSync(join(dir, "release.tgz"));
  let url = "https://registry.example/pi-sample-0.0.5.tgz";
  const exec = async () => ({ code: 0, stdout: JSON.stringify(url) });
  const npm = new NpmPackage(sample("/"), { exec, cwd: "/", fetch: async () => new Response(bytes) });
  assert.match(await npm.notes("0.0.5", "0.0.3"), /pi-sample 0\.0\.5[^]*pi-sample 0\.0\.4/);
  assert.doesNotMatch(await npm.notes("0.0.5", "0.0.4"), /pi-sample 0\.0\.4/);
  url = "http://registry.example/pi-sample-0.0.5.tgz";
  assert.equal(await npm.notes("0.0.5", "0.0.3"), undefined);
});

const models = (...references) =>
  references.map((reference) => {
    const [provider, ...id] = reference.split("/");
    return { provider, id: id.join("/") };
  });

test("the default model moves to the first scoped model Pi can use, read with Pi's globs and bare names", async () => {
  const removed = new ProviderModels(["sample/"]);
  const available = models("sample/a", "anthropic/claude-sonnet-5", "google/gemini-4", "openrouter/llama-4:free");
  const pick = (...scoped) => fallbackModel(available, scoped, removed).then((model) => model?.id);
  assert.equal(await pick("sample/*", "*SONNET*:high"), "claude-sonnet-5");
  assert.equal(await pick("gemini-4"), "gemini-4");
  assert.equal(await pick("google/gemini-[0-9]"), "gemini-4");
  assert.equal(await pick("google/gemini-[!4]"), undefined);
  assert.equal(await pick("anthropic*"), undefined, "* stays within one segment");
  assert.equal(await pick("openrouter/llama-4:free"), "llama-4:free", "only a thinking level is a suffix");
  assert.equal(await pick("sample/a", "gone/x"), undefined, "no guess outside the user's own list");
});

test("an uninstall takes its models out of the global settings and only counts a project's", () => {
  const calls = [];
  const record =
    (name) =>
    (...args) =>
      void calls.push([name, ...args]);
  const settings = {
    getGlobalSettings: () => ({
      defaultProvider: "sample",
      defaultModel: "a",
      enabledModels: ["sample/a", "anthropic/claude", "sample/b:high"],
      modelThinkingLevels: { "sample/a": "high", "anthropic/claude": "low" },
    }),
    getProjectSettings: () => ({ enabledModels: ["sample/a"], defaultProvider: "sample" }),
    setEnabledModels: record("scoped"),
    setDefaultModelAndProvider: record("default"),
    removeModelThinkingLevel: record("thinking"),
  };
  const [fallback] = models("anthropic/claude");
  assert.deepEqual(removeReferences(settings, new ProviderModels(["sample/"]), fallback), {
    removed: 2,
    inProject: 2,
    defaultModel: { from: "sample/a", to: "anthropic/claude" },
  });
  assert.deepEqual(calls, [
    ["scoped", ["anthropic/claude"]],
    ["thinking", "sample", "a"],
    ["default", "anthropic", "claude"],
  ]);
});

for (const state of ["{bad", { ...RECORD, schema: 2, setup: { installed: true } }, { schema: 1 }])
  test("startup preserves unusable state: " + JSON.stringify(state), (t) => {
    const agentDir = tempDir(t);
    const log = new VersionLog(agentDir, sample("/"));
    writeFiles(agentDir, { "pi-sample/state.json": state });
    const before = readFileSync(log.file, "utf8");
    log.start();
    assert.equal(readFileSync(log.file, "utf8"), before);
  });
