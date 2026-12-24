import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DefaultPackageManager } from "@earendil-works/pi-coding-agent";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { pluginEntry } from "../../src/entry.ts";
import { PackageLifecycle } from "../../src/lifecycle/lifecycle.ts";
import { changelogKey } from "../../src/lifecycle/sources.ts";
import { CHANGELOG, installed, RECORD, RESET_CHANGELOG, sample, SOURCE } from "../support/sample.mjs";

test("reinstalling a lower version after a version reset keeps the data, shows its notes and announces no upgrade", async (t) => {
  const agent = tempDir(t);
  const before = "0.1.10";
  const version = "0.1.0";
  const source = (value) => SOURCE.replace("0.0.3", value);
  const settings = {
    packages: [source(version)],
    extensionChangelogVersions: { [changelogKey({ scope: "user", source: source(before) })]: before },
  };
  const data = installed(agent, settings);
  writeFiles(agent, { "pkg/CHANGELOG.md": RESET_CHANGELOG });
  writeFiles(data, {
    "state.json": { ...RECORD, version: before, extraField: 42 },
    "settings.json": { enabled: false },
  });
  const host = recordingPi();
  const lifecycle = new PackageLifecycle(host.pi, agent, sample(join(agent, "pkg"), { version }));
  lifecycle.register(host.pi);
  const { ctx, record } = recordingContext(agent);
  assert.deepEqual(lifecycle.log.start(), { firstRun: false });
  await host.emit("session_start", { reason: "startup" }, ctx);
  assert.deepEqual(
    host.entries.map(({ data: shown }) => shown.markdown),
    ["## @orbit-labs-ai/pi-sample 0.1.0 — 2026-12-24\n\n- The reset."],
  );
  assert.deepEqual(record.notices, []);
  assert.deepEqual(lifecycle.log.read().extra, { extraField: 42 });
  assert.equal(lifecycle.log.read().version, version);
  assert.equal(lifecycle.log.read().installedAt, RECORD.installedAt);
  assert.deepEqual(readJson(join(agent, "settings.json")), settings);
  assert.deepEqual(readJson(join(data, "settings.json")), { enabled: false });
  assert.equal(readFileSync(join(data, "data.txt"), "utf8"), "keep");
});

const BUNDLE = "@orbit-labs-ai/orbit-in-pi";
const ENTRY = "Pi/pi-sample/index.ts";
const SOURCE_GIT = "git:github.com/Orbit-Labs-AI/Orbit-in-Pi";
const SOURCE_NPM = "npm:" + BUNDLE;
const OTHER = "Pi/pi-other/index.ts";

function together(t, { source = SOURCE_NPM, filters, project = false } = {}) {
  const agent = tempDir(t);
  const cwd = join(agent, "project");
  const base = project ? join(cwd, ".pi") : agent;
  const root =
    source === SOURCE_GIT
      ? join(base, "git/github.com/Orbit-Labs-AI/Orbit-in-Pi")
      : join(base, "npm/node_modules", BUNDLE);
  const pkg = sample(join(root, "Pi/pi-sample"), { version: "0.0.5" });
  const key = changelogKey({ source, scope: project ? "project" : "user" });
  const packages = [filters ? { source, ...filters } : source, "../other"];
  const settings = {
    packages: project ? [] : packages,
    extensionChangelogVersions: { [key]: "0.1.0" },
  };
  const data = installed(agent, settings);
  if (project) writeFiles(base, { "settings.json": { packages } });
  writeFiles(root, {
    "package.json": { name: BUNDLE, version: "0.1.0", pi: { extensions: ["./" + ENTRY, "./" + OTHER] } },
    "Pi/pi-sample/package.json": { name: pkg.packageName, version: pkg.version, pi: { extensions: ["./index.ts"] } },
    "Pi/pi-sample/CHANGELOG.md": CHANGELOG,
    [ENTRY]: "",
    [OTHER]: "",
  });
  setEnv(t, { PI_OFFLINE: undefined });
  const calls = [];
  const host = recordingPi({
    getSettings: () => ({ packages }),
    exec: async (_, args) => {
      calls.push(args.join(" "));
      return { code: 0, stdout: '"0.1.1"' };
    },
  });
  const removed = t.mock.method(DefaultPackageManager.prototype, "remove", async () => {});
  const { ctx, record } = recordingContext(cwd, { isProjectTrusted: () => project });
  const lifecycle = new PackageLifecycle(host.pi, agent, pkg);
  return { agent, data, root, base, key, lifecycle, host, ctx, record, calls, removed };
}

test("updating a bundled plugin moves the whole pin and keeps every filter and the previous changelog record", async (t) => {
  const source = SOURCE_NPM + "@0.1.0";
  const filters = { extensions: ["-" + OTHER], skills: [] };
  const { lifecycle, root, agent, ctx, record, calls } = together(t, { source, filters });
  const target = SOURCE_NPM + "@0.1.1";
  t.mock.method(DefaultPackageManager.prototype, "install", async (spec) => {
    assert.equal(spec, target);
    writeFiles(root, { "package.json": { name: BUNDLE, version: "0.1.1" } });
  });
  await lifecycle.update(ctx);
  assert.equal(calls[0], "view " + BUNDLE + " version --json");
  assert.match(record.questions[0].title, /Orbit in Pi 0\.1\.0 → 0\.1\.1/);
  assert.equal(record.reloads, 1);
  const settings = readJson(join(agent, "settings.json"));
  assert.deepEqual(settings.packages, [{ source: target, ...filters }, "../other"]);
  assert.deepEqual(settings.extensionChangelogVersions, { [changelogKey({ source: target, scope: "user" })]: "0.1.0" });
});

test("a Git clone gives Pi's update command instead of asking npm", async (t) => {
  const { lifecycle, ctx, record, calls } = together(t, { source: SOURCE_GIT });
  await lifecycle.update(ctx);
  assert.ok(record.notices[0].message.includes("pi update " + SOURCE_GIT));
  assert.deepEqual([...record.questions, ...calls], []);
});

for (const [project, source, filters] of [
  [false, SOURCE_NPM, undefined],
  [true, SOURCE_GIT, { extensions: ["Pi/**", "!" + OTHER, "+" + ENTRY], skills: [], prompts: ["abc"] }],
]) {
  test("uninstall switches off only the bundled extension, not the package: " + source, async (t) => {
    const { lifecycle, ctx, record, data, agent, base, root, key, removed } = together(t, { project, source, filters });
    await lifecycle.uninstall(ctx, { paths: [data] });
    assert.match(record.questions[0].message, /Disable Pi Sample in/);
    assert.doesNotMatch(record.questions[0].message, /Unregister/);
    assert.equal(record.reloads, 1);
    assert.equal(removed.mock.callCount(), 0);
    assert.ok(!existsSync(data));
    assert.ok(existsSync(join(root, OTHER)));
    const settings = readJson(join(base, "settings.json"));
    assert.deepEqual(settings.packages, [
      { source, ...filters, extensions: project ? ["Pi/**", "!" + OTHER, "-" + ENTRY] : ["-" + ENTRY] },
      "../other",
    ]);
    assert.deepEqual(readJson(join(agent, "settings.json")).extensionChangelogVersions, { [key]: "0.1.0" });
  });
}

test("the bundle does not duplicate Pi's changelog or ask npm on startup", async (t) => {
  const { agent, lifecycle, ctx, host, calls } = together(t);
  writeFiles(agent, {
    "settings.json": {
      packages: [SOURCE_NPM, SOURCE.replace("0.0.3", "0.0.5")],
      extensionChangelogVersions: { [changelogKey({ source: SOURCE, scope: "user" })]: "0.0.3" },
    },
  });
  lifecycle.register(host.pi);
  lifecycle.log.start();
  await host.emit("session_start", { reason: "startup" }, ctx);
  await lifecycle.announceUpdate(ctx);
  assert.deepEqual([...host.entries, ...calls], []);
});

test("registration stays synchronous without a second copy and Pi's filter can turn the standalone one off", async (t) => {
  const { agent, lifecycle } = together(t);
  setEnv(t, { PI_CODING_AGENT_DIR: agent });
  const entry = pluginEntry(lifecycle.identity, (pi) => pi.registerCommand("sample", {}));
  const normal = recordingPi();
  entry(normal.pi);
  assert.ok(normal.commands.has("sample"));
  writeFiles(agent, {
    "standalone/package.json": { name: lifecycle.identity.packageName, pi: { extensions: ["./index.ts"] } },
    "standalone/index.ts": "",
    "settings.json": { packages: [{ source: "./standalone", extensions: [] }, SOURCE_NPM] },
  });
  const filtered = recordingPi();
  await entry(filtered.pi);
  assert.ok(filtered.commands.has("sample"));
  writeFiles(agent, { "settings.json": { packages: ["./standalone", SOURCE_NPM] } });
  const duplicate = recordingPi();
  await entry(duplicate.pi);
  assert.ok(!duplicate.commands.size);
  const { ctx, record } = recordingContext(agent);
  await duplicate.emit("session_start", {}, ctx);
  await duplicate.emit("session_start", {}, ctx);
  assert.equal(record.notices.length, 1);
  assert.match(record.notices[0].message, /Remove .\/standalone to use the copy in Orbit in Pi/);
});
