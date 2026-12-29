import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { piProgram } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PackageLifecycle } from "../../src/lifecycle/lifecycle.ts";
import { NpmPackage } from "../../src/lifecycle/npm.ts";
import { changelogKey } from "../../src/lifecycle/sources.ts";
import { installed, NPM_FOLDER, sample, SOURCE } from "../support/sample.mjs";

const LATEST = SOURCE.replace("0.0.3", "0.0.4");
const NPM_ANSWERS = async () => ({ code: 0, stdout: '"0.0.4"', stderr: "", killed: false });
const settingsOf = (agentDir) => readJson(join(agentDir, "settings.json"));

/** The package in a real agent folder; npm itself is replaced, since nothing may be installed from a registry. */
function setup(
  t,
  { settings, context, exec = NPM_ANSWERS, npm = async () => undefined, folder = NPM_FOLDER, ...pi } = {},
) {
  setEnv(t, { PI_OFFLINE: undefined });
  const agentDir = tempDir(t);
  const data = installed(agentDir, settings);
  const manager = DefaultPackageManager.prototype;
  const apply = async (spec) => {
    await npm(spec);
    const name = "@orbit-labs-ai/pi-sample";
    const version = spec.startsWith(name + "@0.") ? spec.slice(name.length + 1) : "0.0.4";
    writeFiles(agentDir, { [`npm/node_modules/${name}/package.json`]: { name, version } });
  };
  t.mock.method(manager, "installNpm", (parsed) => apply(parsed.spec));
  t.mock.method(manager, "installNpmBatch", ([spec]) => apply(spec));
  t.mock.method(manager, "getLatestNpmVersion", async () => "0.0.4");
  t.mock.method(manager, "getLegacyGlobalNpmInstallPath", () => undefined);
  t.mock.method(DefaultPackageManager.prototype, "remove", async () => undefined);
  const { ctx, record, expire } = recordingContext(agentDir, context);
  const lifecycle = new PackageLifecycle(recordingPi({ exec, ...pi }).pi, agentDir, sample(join(agentDir, folder)));
  return { agentDir, data, ctx, record, expire, lifecycle, last: () => record.notices.at(-1) };
}

/** What another Pi does to settings.json in the meantime. */
async function elsewhere(agentDir, change) {
  const other = SettingsManager.create(agentDir, agentDir);
  await change(other);
  await other.flush();
}

test(
  "before an update you can read the rest of every plugin's notes and still say no",
  { timeout: 10_000 },
  async (t) => {
    const screen = new Screen(t, { columns: 40, rows: 10 });
    const app = setup(t, { context: { ui: screen.ui } });
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    t.after(() => delete process.stdout.isTTY);
    t.mock.method(NpmPackage.prototype, "notes", async () =>
      [
        "## @orbit-labs-ai/sample 0.0.4",
        "### Pi Metrics 0.0.4",
        "#### Dashboard",
        "- **Tabs fit.** Extra details.",
        ...Array.from({ length: 30 }, (_, i) => "- More " + i),
        "### Pi Rich Content 0.0.4",
        "#### Comments",
        "- **Edit replies.**",
        "  Also after resuming.",
      ].join("\n"),
    );
    const update = app.lifecycle.update(app.ctx);
    await until(() => screen.text.includes("Update Pi Sample"), "the question");
    assert.match(screen.text, /Enter read on/);
    screen.press("end");
    assert.match(screen.text, /Pi Rich Content: Edit replies\./);
    assert.doesNotMatch(screen.text, /####|More 29/);
    screen.clickOn("All notes");
    assert.match(screen.text, /Dashboard[^]*Extra details/);
    screen.press("end");
    assert.match(screen.text, /More 29[^]*Also after resuming/);
    assert.doesNotMatch(screen.text, /####|Enter Yes/);
    screen.press("escape");
    assert.match(screen.text, /Enter Yes/);
    screen.press("escape");
    await update;
    assert.deepEqual(settingsOf(app.agentDir).packages, [SOURCE]);
    assert.equal(app.record.reloads, 0);
  },
);

test("a pinned registration is moved to the new version, with Pi's changelog record and other sessions' changes kept", async (t) => {
  const key = (source) => changelogKey({ source, scope: "user" });
  const app = setup(t, {
    settings: { extensionChangelogVersions: { [key(SOURCE)]: "0.0.2", other: "1.0.0" } },
    npm: () =>
      elsewhere(app.agentDir, (other) => other.setPackages([{ source: SOURCE, extensions: ["x"] }, "npm:added"])),
  });
  let stopped = 0;
  await app.lifecycle.update(app.ctx, async () => void stopped++);
  assert.match(app.record.questions[0].title, /Update Pi Sample 0\.0\.3 → 0\.0\.4\?/);
  assert.match(app.record.questions[0].message, /shows what's new at its next start/);
  assert.doesNotMatch(app.record.questions[0].message, /What's new since/);
  assert.deepEqual(settingsOf(app.agentDir).packages, [{ source: LATEST, extensions: ["x"] }, "npm:added"]);
  assert.deepEqual(settingsOf(app.agentDir).extensionChangelogVersions, { other: "1.0.0", [key(LATEST)]: "0.0.2" });
  assert.deepEqual(
    [stopped, app.record.reloads, app.last().message],
    [1, 1, "Reloaded. Pi Sample 0.0.4 is installed."],
  );
});

test("an unpinned registration is updated in place, and one under an earlier name moves to the current one", async (t) => {
  const plain = setup(t, { settings: { packages: ["npm:@orbit-labs-ai/pi-sample"] } });
  await plain.lifecycle.update(plain.ctx);
  assert.deepEqual(settingsOf(plain.agentDir).packages, ["npm:@orbit-labs-ai/pi-sample"]);
  t.mock.restoreAll();
  const renamed = setup(t, {
    folder: "npm/node_modules/@orbit/pi-sample",
    settings: { packages: ["npm:@orbit/pi-sample@0.0.1", "npm:other"] },
    exec: async () => ({ code: 0, stdout: '"0.0.3"' }),
  });
  writeFiles(renamed.lifecycle.identity.root, { "package.json": { name: "@orbit/pi-sample", version: "0.0.1" } });
  await renamed.lifecycle.update(renamed.ctx);
  assert.deepEqual(settingsOf(renamed.agentDir).packages.toSorted(), ["npm:other", SOURCE].toSorted());
  assert.equal(renamed.record.reloads, 1, renamed.last().message);
});

test("an update that finds its registration gone, or fails half way, says what is installed now", async (t) => {
  const gone = setup(t, { npm: () => elsewhere(gone.agentDir, (other) => other.setPackages(["npm:added"])) });
  await gone.lifecycle.update(gone.ctx);
  assert.match(gone.last().message, /registrations changed.* already has 0\.0\.4; run the update again to finish/);
  assert.deepEqual(settingsOf(gone.agentDir).packages, ["npm:added"], "a removed source is not brought back");
  t.mock.restoreAll();
  const failing = setup(t, {
    npm: async () => {
      throw new Error("npm ERR! 404");
    },
  });
  await failing.lifecycle.update(failing.ctx);
  assert.deepEqual(failing.last(), {
    level: "error",
    message: "Update failed: npm ERR! 404. Pi keeps loading the installed version.",
  });
  assert.equal(failing.record.reloads, 0);
});

test("nothing is asked when the release is current, npm does not answer, or Pi replaced the session meanwhile", async (t) => {
  const current = setup(t, { exec: async () => ({ code: 0, stdout: '"0.0.3"' }) });
  await current.lifecycle.update(current.ctx);
  assert.equal(current.last().message, "Pi Sample 0.0.3 is up to date.");
  t.mock.restoreAll();
  const silent = setup(t, { exec: async () => ({ code: 1, stdout: "" }) });
  await silent.lifecycle.update(silent.ctx);
  assert.match(silent.last().message, /^Could not read the latest/);
  t.mock.restoreAll();
  const replaced = setup(t, { exec: () => (replaced.expire(), NPM_ANSWERS()) });
  await replaced.lifecycle.update(replaced.ctx);
  assert.deepEqual([replaced.record.notices, replaced.record.questions], [[], []]);
});

test("npm is asked at most once a day, and a check that ends after the uninstall leaves nothing behind", async (t) => {
  let calls = 0;
  const app = setup(t, { exec: () => (calls++, NPM_ANSWERS()) });
  const day = Date.parse("2026-12-02T00:00:00Z");
  assert.deepEqual(
    [await app.lifecycle.newerVersion(day), await app.lifecycle.newerVersion(day + 1000), calls],
    ["0.0.4", undefined, 1],
  );
  const pending = app.lifecycle.newerVersion(day + 25 * 60 * 60 * 1000);
  rmSync(app.data, { recursive: true });
  assert.equal(await pending, "0.0.4");
  assert.equal(existsSync(app.data), false);
});

test("an uninstall removes the registration, the data, the models and what refers to them, and keeps other sessions' changes", async (t) => {
  const claude = { provider: "anthropic", id: "claude" };
  const moved = [];
  const app = setup(t, {
    settings: {
      packages: [SOURCE, "npm:sibling@1.0.0"],
      defaultProvider: "sample",
      defaultModel: "a",
      enabledModels: ["sample/a", "anthropic/claude"],
      modelThinkingLevels: { "sample/a": "high", "anthropic/claude": "low" },
      compaction: {
        enabled: true,
        modelOverrides: { "sample/a": { reserveTokens: 1 }, "anthropic/claude": { reserveTokens: 2 } },
      },
    },
    context: {
      model: { provider: "sample", id: "a" },
      modelRegistry: { getAvailable: () => [claude], find: () => claude },
      answers: {
        confirm: async () => (
          await elsewhere(app.agentDir, (other) => other.setPackages([SOURCE, "npm:sibling@2.0.0"])),
          true
        ),
      },
    },
    setModel: async (model) => (moved.push(model.id), true),
  });
  const ran = [];
  await app.lifecycle.uninstall(app.ctx, () => ({
    paths: [app.data, join(app.data, "logs")],
    providerPrefixes: ["sample/"],
    signIns: ["sample-2"],
    notes: ["Logins stay."],
    steps: [
      {
        label: "Clean up",
        run: () =>
          elsewhere(app.agentDir, (other) => other.setEnabledModels(["sample/a", "anthropic/claude", "google/gemini"])),
      },
    ],
    stop: async () => void ran.push(existsSync(app.data)),
    freeze: () => void ran.push("frozen"),
  }));
  const { message } = app.record.questions[0];
  assert.match(
    message,
    /^Unregister npm:.*\nDelete .*pi-sample\nClean up\nRemove sample\/\* models.*\n\nLogins stay\.\n\nPi reloads/,
  );
  assert.deepEqual(ran, [true, "frozen"], "processes stop while the files are there, then nothing may write any more");
  const settings = settingsOf(app.agentDir);
  assert.deepEqual(settings.packages, ["npm:sibling@2.0.0"]);
  assert.deepEqual(settings.enabledModels, ["anthropic/claude", "google/gemini"]);
  assert.deepEqual(
    [settings.defaultProvider, settings.modelThinkingLevels],
    ["anthropic", { "anthropic/claude": "low" }],
  );
  assert.deepEqual(settings.compaction, {
    enabled: true,
    modelOverrides: { "anthropic/claude": { reserveTokens: 2 } },
  });
  assert.deepEqual([existsSync(app.data), moved, app.record.reloads], [false, ["claude"], 1]);
  assert.match(
    app.last().message,
    /^Reloaded\. Pi Sample was removed\.\n.*moved from sample\/a to anthropic\/claude.*This session now uses anthropic\/claude/s,
  );
});

test("what an update and an uninstall did is said after the reload, which clears the chat, or how to go on without one", async (t) => {
  for (const [command, done, next] of [
    ["update", "Pi Sample 0.0.4 is installed.", "Run /reload to load it."],
    ["uninstall", "Pi Sample was removed.", "Run /reload to unload it."],
  ]) {
    const run = async (reload) => {
      const app = setup(t, { context: { reload: () => reload(app) } });
      await app.lifecycle[command](app.ctx, command === "uninstall" ? () => ({ paths: [app.data] }) : undefined);
      t.mock.restoreAll();
      return app.record.notices.map(({ message }) => message);
    };
    const cleared = await run(async ({ record, expire }) => {
      record.notices.length = 0;
      expire();
    });
    assert.deepEqual(cleared, ["Reloaded. " + done]);
    assert.deepEqual(await run(async () => {}), [done + " " + next], "Pi refuses during a turn");
  }
});

for (const [obstacle, prepare, reason] of [
  [
    "a process does not stop",
    () => ({
      stop: async () => {
        throw new Error("busy");
      },
    }),
    /could not be stopped \(busy\); nothing was changed/,
  ],
  [
    "settings.json is read-only",
    (app) => void chmodSync(join(app.agentDir, "settings.json"), 0o444),
    /cannot be written; nothing was changed/,
  ],
  [
    "settings.json changes just before Pi writes it",
    (app, t) => {
      const original = SettingsManager.prototype.setPackages;
      t.mock.method(SettingsManager.prototype, "setPackages", function setPackages(...args) {
        const done = original.apply(this, args);
        writeFiles(app.agentDir, {
          "settings.json": { packages: [SOURCE, "npm:added"], enabledModels: ["sample/a"] },
        });
        return done;
      });
    },
    /Settings changed in another session.*its data was kept/,
  ],
]) {
  test(
    `an uninstall takes nothing when ${obstacle}`,
    { skip: process.getuid?.() === 0 && "root writes read-only files" },
    async (t) => {
      const app = setup(t, { settings: { enabledModels: ["sample/a"] } });
      const plan = { paths: [app.data], providerPrefixes: ["sample/"], ...prepare(app, t) };
      await app.lifecycle.uninstall(app.ctx, () => plan);
      assert.equal(app.last().level, "error");
      assert.match(app.last().message, reason);
      assert.equal(readFileSync(join(app.data, "data.txt"), "utf8"), "keep");
      assert.ok(settingsOf(app.agentDir).packages.includes(SOURCE));
      assert.deepEqual(settingsOf(app.agentDir).enabledModels, ["sample/a"]);
      assert.equal(app.record.reloads, 0);
    },
  );
}

test("an uninstall waits for a turn to end, and a package loaded with -e is only unloaded", async (t) => {
  const busy = setup(t, { context: { isIdle: () => false } });
  await busy.lifecycle.uninstall(busy.ctx, () => ({ paths: [busy.data] }));
  assert.deepEqual([busy.record.questions, busy.last().level], [[], "warning"]);
  t.mock.restoreAll();
  const loose = setup(t, { settings: { packages: [] } });
  await loose.lifecycle.uninstall(loose.ctx, () => ({ paths: [loose.data] }));
  assert.match(loose.last().message, /Stop passing it with -e/);
  assert.equal(existsSync(loose.data), false);
});

test("uninstall resolves user and project registrations where Pi stored each one, never against cwd", async (t) => {
  const app = setup(t, {
    folder: "pkg",
    settings: { packages: ["./pkg", { source: "./project/pkg", skills: [] }] },
    context: { isProjectTrusted: () => true },
  });
  app.ctx.cwd = join(app.agentDir, "project");
  writeFiles(app.agentDir, {
    "pkg/index.ts": "",
    "project/pkg/index.ts": "",
    "project/.pi/settings.json": { packages: [{ source: "../../pkg", extensions: [] }, "../pkg"] },
  });
  await app.lifecycle.uninstall(app.ctx, () => ({ paths: [app.data] }));
  assert.deepEqual(settingsOf(app.agentDir).packages, [{ source: "./project/pkg", skills: [] }]);
  assert.deepEqual(settingsOf(join(app.ctx.cwd, ".pi")).packages, ["../pkg"]);
  assert.equal(existsSync(app.data), false);
});

test("if Pi did not persist a removal the package keeps its data and stays live", async (t) => {
  const app = setup(t);
  t.mock.method(SettingsManager.prototype, "setPackages", () => {});
  let frozen = false;
  await app.lifecycle.uninstall(app.ctx, () => ({
    paths: [app.data],
    freeze: () => {
      frozen = true;
    },
  }));
  assert.equal(existsSync(app.data), true);
  assert.equal(frozen, false);
  assert.match(app.last().message, /its data was kept/);
});

for (const providerPrefixes of [[], ["sample/"]])
  test(
    "a new registration blocks sign-out " + (providerPrefixes.length ? "with" : "without") + " model cleanup",
    async (t) => {
      const app = setup(t);
      writeFiles(app.agentDir, { "auth.json": { dummy: {} } });
      await app.lifecycle.uninstall(app.ctx, () => ({
        paths: [app.data],
        providerPrefixes,
        signIns: ["dummy"],
        steps: [{ label: "Reinstall", run: () => elsewhere(app.agentDir, (other) => other.setPackages([SOURCE])) }],
      }));
      assert.match(app.last().message, /partly removed.*registrations changed/is);
      assert.doesNotMatch(app.last().message, /signed in|logout/i);
      assert.equal(app.record.reloads, 0);
    },
  );

test("renaming a filtered registration keeps its place and allowlists", async (t) => {
  const old = { source: "npm:@orbit/pi-sample@0.0.2", extensions: [], skills: [], prompts: ["a"] };
  const app = setup(t, { settings: { packages: ["npm:first", old, "npm:last"] } });
  await app.lifecycle.update(app.ctx);
  assert.deepEqual(settingsOf(app.agentDir).packages, ["npm:first", { ...old, source: LATEST }, "npm:last"]);
});

test("a rename never overwrites another registration of its target", async (t) => {
  const packages = [{ source: "npm:@orbit/pi-sample", skills: [] }, SOURCE];
  const app = setup(t, { settings: { packages } });
  await app.lifecycle.update(app.ctx);
  assert.equal(app.record.reloads, 0);
  assert.deepEqual(settingsOf(app.agentDir).packages, packages);
});

test("Pi would skip a v-prefixed exact pin, so the kit explicitly installs and repins it", async (t) => {
  const calls = [];
  const app = setup(t, {
    settings: { packages: [SOURCE.replace("@0.0.3", "@v0.0.3")] },
    npm: (spec) => calls.push(spec),
  });
  await app.lifecycle.update(app.ctx);
  assert.deepEqual(calls, [LATEST.slice(4)]);
  assert.deepEqual(settingsOf(app.agentDir).packages, [LATEST]);
  assert.equal(app.record.reloads, 1);
});

test("the manager decides range updates and an unchanged installation is never announced as latest", async (t) => {
  const range = SOURCE.replace("@0.0.3", "@^0.0.3");
  const app = setup(t, { settings: { packages: [range] } });
  writeFiles(app.agentDir, {
    "npm/node_modules/@orbit-labs-ai/pi-sample/package.json": { name: "@orbit-labs-ai/pi-sample", version: "0.0.3" },
  });
  t.mock.method(DefaultPackageManager.prototype, "getLatestNpmVersion", async () => "0.0.3");
  await app.lifecycle.update(app.ctx);
  assert.equal(app.record.reloads, 0);
  assert.doesNotMatch(app.last().message, /0.0.4 installed/);
  assert.deepEqual(settingsOf(app.agentDir).packages, [range]);
});

test("fallback follows Pi for slashed IDs, partial names, thinking suffixes and invalid globs", async () => {
  const { resolveModelScopeWithDiagnostics } = await import("@earendil-works/pi-coding-agent");
  const { fallbackModel, ProviderModels } = await import("../../src/lifecycle/model-references.ts");
  const models = [
    { provider: "gateway", id: "anthropic/claude" },
    { provider: "anthropic", id: "claude" },
  ];
  const removed = new ProviderModels(["sample/"]);
  const available = [{ provider: "sample", id: "claude" }, ...models];
  for (const patterns of [
    ["anthropic/claude"],
    ["anthropic/cla"],
    ["anthropic/[z-a]", "anthropic/claude:high"],
    ["*laud*"],
  ]) {
    const { scopedModels } = await resolveModelScopeWithDiagnostics(patterns, { getAvailable: () => models });
    assert.deepEqual(await fallbackModel(available, patterns, removed), scopedModels[0]?.model, patterns.join(","));
  }
});

test("an invalid scope cannot block removing other model references", async (t) => {
  const app = setup(t, {
    settings: { enabledModels: ["sample/a", "anthropic/[z-a]"] },
    context: { modelRegistry: { getAvailable: () => [{ provider: "anthropic", id: "claude" }] } },
  });
  await app.lifecycle.uninstall(app.ctx, () => ({ paths: [], providerPrefixes: ["sample/"] }));
  assert.deepEqual(settingsOf(app.agentDir).enabledModels, ["anthropic/[z-a]"]);
});

test("a simultaneous check shares the npm request and reserves the day for other sessions", async (t) => {
  let calls = 0;
  const app = setup(t, {
    exec: () => {
      calls++;
      return NPM_ANSWERS();
    },
  });
  const next = new PackageLifecycle(
    recordingPi({
      exec: () => {
        calls++;
        return NPM_ANSWERS();
      },
    }).pi,
    app.agentDir,
    app.lifecycle.identity,
  );
  const now = Date.now();
  const results = await Promise.all([
    app.lifecycle.newerVersion(now),
    app.lifecycle.newerVersion(now),
    next.newerVersion(now),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(results, ["0.0.4", "0.0.4", undefined]);
});

test("an announcement nobody sees never runs npm or consumes a check", async (t) => {
  let calls = 0;
  const app = setup(t, {
    context: { hasUI: false },
    exec: () => {
      calls++;
      return NPM_ANSWERS();
    },
  });
  await app.lifecycle.announceUpdate(app.ctx);
  assert.equal(calls, 0);
  assert.equal(app.lifecycle.log.checkDue(), true);
});

test("uninstall signs out only the same accounts the user agreed to remove", async (t) => {
  const app = setup(t);
  const { argv } = process;
  t.after(() => (process.argv = argv));
  process.argv = [process.execPath, piProgram()];
  const save = (key) =>
    writeFiles(app.agentDir, {
      "auth.json": { replaced: { type: "api_key", key }, same: { type: "api_key", key: "fixture" } },
    });
  save("before");
  await app.lifecycle.uninstall(app.ctx, () => ({
    paths: [],
    signIns: ["replaced", "same"],
    steps: [{ label: "Clean up", run: () => save("after") }],
  }));
  assert.deepEqual(readJson(join(app.agentDir, "auth.json")), { replaced: { type: "api_key", key: "after" } });
  assert.match(app.last().message, /Still signed in: replaced/);
});

test("a large Pi auth file still lists the sign-ins that uninstall would remove", async (t) => {
  const app = setup(t);
  writeFiles(app.agentDir, { "auth.json": { padding: "x".repeat(300 * 1024), dummy: {} } });
  await app.lifecycle.uninstall(app.ctx, () => ({ paths: [], signIns: ["dummy"] }));
  assert.match(app.record.questions[0].message, /Sign out dummy/);
  assert.match(app.last().message, /Still signed in: dummy/);
});

test("uninstall started by a flag asks for a restart rather than promising a reload", async (t) => {
  const app = setup(t, { context: { reload: undefined } });
  await app.lifecycle.uninstall(app.ctx, () => ({ paths: [] }));
  assert.match(app.record.questions[0].message, /Restart Pi/);
  assert.doesNotMatch(app.record.questions[0].message, /Pi reloads/);
  assert.match(app.last().message, /Restart Pi/);
});

test("neither a file name nor an uninstall failure can steer the terminal", async (t) => {
  const app = setup(t);
  writeFiles(app.data, { "bad\u202ename": "" });
  await app.lifecycle.uninstall(app.ctx, () => ({
    paths: [join(app.data, "bad\u202ename")],
    stop: async () => {
      throw Error("bad\u202epath");
    },
  }));
  assert.doesNotMatch(app.record.questions[0].message, /\u202e/);
  assert.doesNotMatch(app.last().message, /\u202e/);
});
