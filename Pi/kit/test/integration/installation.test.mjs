import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DefaultPackageManager } from "@earendil-works/pi-coding-agent";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { pluginEntry } from "../../src/entry.ts";
import { PackageLifecycle } from "../../src/lifecycle/lifecycle.ts";
import { changelogKey } from "../../src/lifecycle/sources.ts";
import { CHANGELOG, installed, RECORD, sample, SOURCE } from "../support/sample.mjs";

const BUNDLE = "@orbit-labs-ai/orbit-in-pi";
const ENTRY = "Pi/pi-sample/index.ts";
const SOURCE_GIT = "git:github.com/Orbit-Labs-AI/Orbit-in-Pi";
const SOURCE_NPM = "npm:" + BUNDLE;
const OTHER = "Pi/pi-other/index.ts";
const SINGLE = "npm:@orbit-labs-ai/pi-sample";

/** Orbit in Pi with the plugin in it; `single` also registers the plugin on its own, and `alone` runs that copy. */
function together(t, { source = SOURCE_NPM, filters, project = false, single = false } = {}) {
  const agent = tempDir(t);
  const cwd = join(agent, "project");
  const base = project ? join(cwd, ".pi") : agent;
  const root = source.startsWith(SOURCE_GIT)
    ? join(base, "git/github.com/Orbit-Labs-AI/Orbit-in-Pi")
    : join(base, "npm/node_modules", BUNDLE);
  const pkg = sample(join(root, "Pi/pi-sample"), { version: "0.0.5" });
  const key = changelogKey({ source, scope: project ? "project" : "user" });
  const packages = [filters ? { source, ...filters } : source, single ? SINGLE : "../other"];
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
  const copy = sample(join(agent, "npm/node_modules/@orbit-labs-ai/pi-sample"), { version: "0.0.5" });
  if (single)
    writeFiles(copy.root, {
      "package.json": { name: copy.packageName, version: copy.version, pi: { extensions: ["./index.ts"] } },
      "index.ts": "",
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
  const alone = new PackageLifecycle(host.pi, agent, copy);
  return { agent, cwd, data, root, base, key, lifecycle, alone, host, ctx, record, calls, removed };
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
  t.mock.restoreAll();
  const pinned = together(t, { source: SOURCE_GIT + "@v0.1.0" });
  await pinned.lifecycle.update(pinned.ctx);
  assert.match(pinned.record.notices[0].message, /pi install git:[^@]+Orbit-in-Pi@<tag>/, "pi update keeps to the tag");
});

/** The bundle in both scopes, each with a version on the disk. npm is replaced; Pi's manager decides what it runs for. */
function scopes(t, { user, project, loaded = "user" }) {
  const app = together(t, { source: user.source });
  const folder = { user: app.agent, project: join(app.cwd, ".pi") };
  const at = (scope) => join(folder[scope], "npm/node_modules", BUNDLE);
  const put = (scope, version) =>
    writeFiles(at(scope), {
      "package.json": { name: BUNDLE, version, pi: { extensions: ["./" + ENTRY] } },
      "Pi/pi-sample/package.json": { name: "@orbit-labs-ai/pi-sample", version },
    });
  if (user.version) put("user", user.version);
  if (project?.version) put("project", project.version);
  writeFiles(folder.user, { "settings.json": { packages: [user.source] } });
  if (project) writeFiles(folder.project, { "settings.json": { packages: [project.source] } });
  const runs = [];
  const npm = (specs, scope) => {
    runs.push([scope, ...specs]);
    put(scope, "0.1.1");
  };
  const manager = DefaultPackageManager.prototype;
  t.mock.method(manager, "installNpm", async ({ spec }, scope) => npm([spec], scope));
  t.mock.method(manager, "installNpmBatch", async (specs, scope) => npm(specs, scope));
  t.mock.method(manager, "getLatestNpmVersion", async () => "0.1.1");
  t.mock.method(manager, "getLegacyGlobalNpmInstallPath", () => undefined);
  app.ctx.isProjectTrusted = () => true;
  const identity = sample(join(at(loaded), "Pi/pi-sample"), { version: (loaded === "user" ? user : project).version });
  const packages = () => Object.values(folder).map((path) => readJson(join(path, "settings.json")).packages);
  return { ...app, lifecycle: new PackageLifecycle(app.host.pi, app.agent, identity), runs, packages };
}

test("an update runs npm once for each installation, and a project's filter is none", async (t) => {
  const filter = { source: SOURCE_NPM, autoload: false, extensions: ["-" + OTHER] };
  const filtered = scopes(t, { user: { source: SOURCE_NPM, version: "0.1.0" }, project: { source: filter } });
  await filtered.lifecycle.update(filtered.ctx);
  assert.deepEqual(filtered.runs, [["user", BUNDLE + "@latest"]]);
  assert.deepEqual([filtered.record.reloads, filtered.packages()], [1, [[SOURCE_NPM], [filter]]]);
  t.mock.restoreAll();
  const outdated = { source: SOURCE_NPM, version: "0.1.0" };
  const both = scopes(t, { user: outdated, project: outdated });
  await both.lifecycle.update(both.ctx);
  assert.deepEqual(both.runs.toSorted(), [
    ["project", BUNDLE + "@latest"],
    ["user", BUNDLE + "@latest"],
  ]);
  assert.equal(both.record.reloads, 1);
});

test("an update moves the pins of both scopes, and finishes one that npm had installed already", async (t) => {
  const pin = (version) => SOURCE_NPM + "@" + version;
  const project = { source: { source: pin("0.1.0"), skills: [] }, version: "0.1.1" };
  const app = scopes(t, { user: { source: pin("0.1.0"), version: "0.1.0" }, project });
  await app.lifecycle.update(app.ctx);
  assert.deepEqual(app.runs.toSorted(), [
    ["project", BUNDLE + "@0.1.1"],
    ["user", BUNDLE + "@0.1.1"],
  ]);
  assert.deepEqual(app.packages(), [[pin("0.1.1")], [{ source: pin("0.1.1"), skills: [] }]]);
});

test("an update sees an old copy beside the one that runs, and leaves a newer one alone", async (t) => {
  const stale = { source: SOURCE_NPM, version: "0.1.0" };
  const beside = scopes(t, { user: stale, project: { source: SOURCE_NPM, version: "0.1.1" }, loaded: "project" });
  await beside.lifecycle.update(beside.ctx);
  assert.match(beside.record.questions[0].title, /Orbit in Pi 0\.1\.0 → 0\.1\.1/);
  assert.deepEqual(beside.runs, [["user", BUNDLE + "@latest"]]);
  t.mock.restoreAll();
  const newer = { source: SOURCE_NPM + "@0.1.2", version: "0.1.2" };
  const ahead = scopes(t, { user: stale, project: newer });
  await ahead.lifecycle.update(ahead.ctx);
  assert.deepEqual([ahead.runs, ahead.packages()[1]], [[["user", BUNDLE + "@latest"]], [newer.source]]);
  assert.equal(ahead.record.reloads, 1);
});

test("a registry check that fails cannot make Pi downgrade an unpinned copy in another scope", async (t) => {
  const app = scopes(t, {
    user: { source: SOURCE_NPM, version: "0.1.0" },
    project: { source: SOURCE_NPM, version: "0.1.2" },
    loaded: "project",
  });
  t.mock.method(DefaultPackageManager.prototype, "getLatestNpmVersion", async () => {
    throw new Error("registry unavailable");
  });
  await app.lifecycle.update(app.ctx);
  assert.deepEqual(app.runs, [["user", BUNDLE + "@latest"]]);
  assert.equal(app.record.reloads, 1);
});

test("an update waits for a new answer when a project turns its installation into a filter", async (t) => {
  const user = { source: SOURCE_NPM, version: "0.1.1" };
  const project = { source: SOURCE_NPM, version: "0.1.0" };
  const app = scopes(t, { user, project, loaded: "project" });
  const filter = { source: SOURCE_NPM, autoload: false, extensions: ["-" + OTHER] };
  app.ctx.ui.confirm = async () => {
    writeFiles(join(app.cwd, ".pi"), { "settings.json": { packages: [filter] } });
    return true;
  };
  await app.lifecycle.update(app.ctx);
  assert.deepEqual(app.runs, []);
  assert.deepEqual(app.packages(), [[SOURCE_NPM], [filter]]);
  assert.match(app.record.notices.at(-1).message, /changed; retry/);
});

test("an update of the copy from Git never updates another one from npm in its place", async (t) => {
  const { agent, lifecycle, ctx, record, calls } = together(t, { source: SOURCE_GIT });
  const updated = t.mock.method(DefaultPackageManager.prototype, "update", async () => {});
  writeFiles(agent, { "settings.json": { packages: [SOURCE_NPM, SOURCE_GIT] } });
  await lifecycle.update(ctx);
  assert.equal(updated.mock.callCount(), 0);
  assert.ok(record.notices[0].message.includes("pi update " + SOURCE_GIT));
  assert.deepEqual([...record.questions, ...calls], []);
});

for (const [project, source, filters] of [
  [false, SOURCE_NPM, undefined],
  [true, SOURCE_GIT, { extensions: ["Pi/**", "!" + OTHER, "+" + ENTRY], skills: [], prompts: ["abc"] }],
]) {
  test("uninstall switches off only the bundled extension, not the package: " + source, async (t) => {
    const { lifecycle, ctx, record, data, agent, base, root, key, removed } = together(t, { project, source, filters });
    await lifecycle.uninstall(ctx, () => ({ paths: [data] }));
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

/** What an uninstall would delete, and whether anybody was asked for it. */
function removal(data) {
  const asked = [];
  const plan = () => {
    asked.push("plan");
    return { paths: [data], providerPrefixes: ["sample/"], signIns: ["dummy"] };
  };
  return { asked, plan };
}

test("uninstalling one of two copies removes only that one, and its data goes with the last", async (t) => {
  const { agent, cwd, data, lifecycle, alone, ctx, record } = together(t, { single: true });
  writeFiles(agent, { "auth.json": { dummy: {} } });
  const { asked, plan } = removal(data);
  await alone.uninstall(ctx, plan);
  const { title, message } = record.questions[0];
  assert.match(title, /^Remove this copy of Pi Sample\?$/);
  assert.match(message, new RegExp("^Unregister " + SINGLE + "\n\n.*also runs from " + SOURCE_NPM));
  assert.deepEqual(asked, [], "nothing is asked about data that stays");
  assert.equal(readFileSync(join(data, "data.txt"), "utf8"), "keep");
  assert.deepEqual(readJson(join(agent, "settings.json")).packages, [SOURCE_NPM]);
  assert.deepEqual(
    [record.reloads, record.notices.at(-1).message],
    [1, "Reloaded. This copy of Pi Sample was removed."],
  );
  const next = recordingContext(cwd);
  await lifecycle.uninstall(next.ctx, plan);
  assert.match(next.record.questions[0].message, /Disable Pi Sample in .*\nDelete .*pi-sample\n/);
  assert.equal(existsSync(data), false);
});

test("a copy installed since the start takes over from the bundled one with its data", async (t) => {
  const { agent, data, lifecycle, ctx, record } = together(t, { single: true });
  await lifecycle.uninstall(ctx, removal(data).plan);
  assert.match(record.questions[0].message, new RegExp("also runs from " + SINGLE));
  assert.ok(existsSync(data));
  assert.deepEqual(readJson(join(agent, "settings.json")).packages, [
    { source: SOURCE_NPM, extensions: ["-" + ENTRY] },
    SINGLE,
  ]);
});

test("a copy the user switched off does not keep the data, but one that runs in other projects does", async (t) => {
  const off = { extensions: ["-" + ENTRY] };
  const idle = together(t, { single: true, filters: off });
  await idle.alone.uninstall(idle.ctx, removal(idle.data).plan);
  assert.match(idle.record.questions[0].title, /^Uninstall Pi Sample\?$/);
  assert.equal(existsSync(idle.data), false);
  t.mock.restoreAll();
  const elsewhere = together(t, { single: true });
  writeFiles(elsewhere.cwd, { ".pi/settings.json": { packages: [{ source: SOURCE_NPM, ...off }] } });
  elsewhere.ctx.isProjectTrusted = () => true;
  await elsewhere.alone.uninstall(elsewhere.ctx, removal(elsewhere.data).plan);
  assert.ok(existsSync(elsewhere.data));
});

test("a copy that is registered during the uninstall keeps what is not deleted yet", async (t) => {
  const register = (agent) =>
    writeFiles(agent, { "settings.json": { packages: [SOURCE_NPM, SINGLE], enabledModels: ["sample/a"] } });
  const asking = together(t, { single: true, filters: { extensions: ["-" + ENTRY] } });
  asking.ctx.ui.confirm = async () => (register(asking.agent), true);
  await asking.alone.uninstall(asking.ctx, removal(asking.data).plan);
  assert.match(
    asking.record.notices.at(-1).message,
    /still installed:[^]*registrations changed[^]*nothing was changed/,
  );
  assert.ok(existsSync(asking.data));
  t.mock.restoreAll();
  const cleaning = together(t, { single: true, filters: { extensions: ["-" + ENTRY] } });
  const steps = [{ label: "Clean up", run: () => register(cleaning.agent) }];
  await cleaning.alone.uninstall(cleaning.ctx, () => ({ ...removal(cleaning.data).plan(), steps }));
  assert.match(cleaning.record.notices.at(-1).message, /partly removed:[^]*Cleanup stopped[^]*registrations changed/);
  assert.deepEqual(readJson(join(cleaning.agent, "settings.json")).enabledModels, ["sample/a"]);
});

test("another copy installed while npm removes the package keeps its data and setup", async (t) => {
  const { agent, alone, ctx, data, record, removed } = together(t, {
    single: true,
    filters: { extensions: ["-" + ENTRY] },
  });
  removed.mock.mockImplementation(async () => writeFiles(agent, { "settings.json": { packages: [SOURCE_NPM] } }));
  const steps = [];
  await alone.uninstall(ctx, () => ({
    paths: [data],
    steps: [{ label: "Remove setup", run: () => steps.push("removed") }],
  }));
  assert.equal(readFileSync(join(data, "data.txt"), "utf8"), "keep");
  assert.deepEqual(steps, []);
  assert.match(record.notices.at(-1).message, /partly removed:[^]*Cleanup stopped[^]*registrations changed/);
});

test("a copy loaded with -e leaves the data to the installed one", async (t) => {
  const { agent, data, host, ctx, record } = together(t);
  const loose = new PackageLifecycle(host.pi, agent, sample(join(agent, "checkout")));
  await loose.uninstall(ctx, removal(data).plan);
  assert.deepEqual([record.questions, record.reloads], [[], 0]);
  assert.match(record.notices[0].message, new RegExp("nothing was removed.*" + SOURCE_NPM + ".*-e", "i"));
  assert.ok(existsSync(data));
});

test("a temporary copy cannot uninstall a registered package of its own name", async (t) => {
  const { agent, data, host, ctx, record } = together(t, { single: true, filters: { extensions: ["-" + ENTRY] } });
  const loose = new PackageLifecycle(host.pi, agent, sample(join(agent, "checkout")));
  await loose.uninstall(ctx, removal(data).plan);
  assert.deepEqual([record.questions, record.reloads], [[], 0]);
  assert.ok(existsSync(data));
  assert.ok(readJson(join(agent, "settings.json")).packages.includes(SINGLE));
  assert.match(record.notices[0].message, /nothing was removed.*-e/i);
});

test("uninstalling a local copy leaves the same plugin from npm registered, with its settings and notes", async (t) => {
  const { agent, data, host, ctx, record } = together(t, { single: true });
  const checkout = sample(join(agent, "checkout"));
  const key = changelogKey({ source: SINGLE, scope: "user" });
  writeFiles(checkout.root, {
    "package.json": { name: checkout.packageName, version: checkout.version, pi: { extensions: ["./index.ts"] } },
    "index.ts": "",
  });
  writeFiles(agent, {
    "settings.json": { packages: ["checkout", SINGLE], extensionChangelogVersions: { [key]: "0.0.5" } },
  });
  await new PackageLifecycle(host.pi, agent, checkout).uninstall(ctx, removal(data).plan);
  assert.ok(existsSync(data));
  assert.match(record.questions[0].message, /^Unregister checkout\n\n.*also runs/);
  const settings = readJson(join(agent, "settings.json"));
  assert.deepEqual(settings.packages, [SINGLE]);
  assert.equal(settings.extensionChangelogVersions[key], "0.0.5");
});

test("reinstalling a lower version after a version reset keeps the data and announces no upgrade", async (t) => {
  const agent = tempDir(t);
  const data = installed(agent);
  writeFiles(data, { "state.json": { ...RECORD, version: "0.1.10", extraField: 42 } });
  const { log } = new PackageLifecycle(recordingPi().pi, agent, sample(join(agent, "pkg"), { version: "0.1.0" }));
  assert.deepEqual(log.start(), { firstRun: false });
  const { version, installedAt, extra } = log.read();
  assert.deepEqual([version, installedAt, extra], ["0.1.0", RECORD.installedAt, { extraField: 42 }]);
  assert.equal(readFileSync(join(data, "data.txt"), "utf8"), "keep");
});

test("a plugin of the bundle that looks for updates asks for the bundle, once for all of them", async (t) => {
  const { agent, lifecycle, host, ctx, record, calls } = together(t);
  const root = join(agent, "npm/node_modules", BUNDLE);
  const identity = sample(join(root, "Pi/pi-other"), { product: "Pi Other", command: "other", dataDir: "pi-other" });
  const other = new PackageLifecycle(host.pi, agent, identity);
  for (const { log } of [lifecycle, other]) log.start();
  await Promise.all([lifecycle.announceUpdate(ctx), other.announceUpdate(ctx)]);
  await other.announceUpdate(ctx);
  assert.deepEqual(calls, ["view " + BUNDLE + " version --json"]);
  assert.deepEqual(
    record.notices.map(({ message }) => message),
    ["Orbit in Pi 0.1.1 is available (installed 0.1.0). Run /sample update."],
  );
  assert.equal(other.log.checkDue(), false, "tomorrow they are due together again");
});

test("a clone of the bundle never asks npm: Pi looks for new commits itself", async (t) => {
  const { lifecycle, ctx, record, calls } = together(t, { source: SOURCE_GIT });
  lifecycle.log.start();
  await lifecycle.announceUpdate(ctx);
  assert.deepEqual([...record.notices, ...calls], []);
});

test("the bundle does not duplicate Pi's changelog or ask npm on startup", async (t) => {
  const { agent, lifecycle, ctx, host, calls } = together(t);
  writeFiles(agent, {
    "settings.json": {
      packages: [SOURCE_NPM, SOURCE.replace("0.0.3", "0.0.5")],
      extensionChangelogVersions: { [changelogKey({ source: SOURCE, scope: "user" })]: "0.0.3" },
    },
  });
  setEnv(t, { PI_CODING_AGENT_DIR: agent });
  pluginEntry(lifecycle.identity, () => {})(host.pi);
  lifecycle.log.start();
  await host.emit("session_start", { reason: "startup" }, ctx);
  assert.deepEqual([...host.entries, ...calls], []);
});

test("a missing package of somebody else costs the start of the bundle no run of npm", async (t) => {
  const { agent, lifecycle } = together(t, { single: true });
  const log = join(agent, "npm.log");
  const npm = join(agent, "npm.sh");
  writeFiles(agent, { "npm.sh": `#!/bin/sh\necho "$@" >> "${log}"\n` });
  chmodSync(npm, 0o755);
  setEnv(t, { PI_CODING_AGENT_DIR: agent });
  const entry = pluginEntry(lifecycle.identity, (pi) => pi.registerCommand("sample", {}));
  const start = async (...packages) => {
    writeFiles(agent, { "settings.json": { packages: [SOURCE_NPM, ...packages, "npm:missing"], npmCommand: [npm] } });
    const host = recordingPi();
    await entry(host.pi);
    return host.commands.has("sample");
  };
  assert.deepEqual([await start(), await start(SINGLE)], [true, false], "the copy on its own goes first");
  assert.equal(existsSync(log), false, existsSync(log) && readFileSync(log, "utf8"));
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
