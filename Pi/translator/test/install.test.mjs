import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyPlan, atLeast, buildPlan, chooseAgents, discoverAgents, parseArgs } from "../scripts/install.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const found = { pi: { version: "1.8.0" }, claude: { version: "2.1.334" } };
let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const install = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(install, "current-version"), "utf8").trim();
    sdkPath = join(install, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* Host-independent installer tests still run without Pi. */
  }
}
const settingsStorageUrl = sdkPath && new URL("./core/settings-manager.js", pathToFileURL(sdkPath)).href;
const hostTest = {
  skip: !sdkPath && "Pi SDK not installed; set PI_SDK_PATH to check settings lock interoperability",
  timeout: 20000,
};

function launch(t, script, env) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "",
    stdout = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  child.stdout.on("data", (data) => {
    stdout += data;
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (status) => resolve({ status, stderr, stdout }));
  });
}
async function waitForFile(path) {
  const deadline = Date.now() + 10000;
  while (!existsSync(path)) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${path}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "translate install spaces-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home"),
    sourceRoot = join(dir, "checkout with spaces"),
    bin = join(dir, "bin");
  for (const path of [
    home,
    bin,
    ...["scripts", "shared", "pi", "claude-code/.claude-plugin", "claude-code/hooks"].map((p) => join(sourceRoot, p)),
  ])
    mkdirSync(path, { recursive: true });
  for (const file of [
    "install.sh",
    "scripts/install.mjs",
    "shared/core.mjs",
    "shared/features.mjs",
    "shared/literals.mjs",
    "shared/recall.mjs",
    "shared/file-update.mjs",
    "claude-code/hooks/features.js",
    "claude-code/hooks/literals.js",
    "claude-code/hooks/recall.js",
    "config.example.json",
    "control.mjs",
  ])
    copyFileSync(join(root, file), join(sourceRoot, file));
  for (const file of [
    "pi/index.ts",
    "claude-code/bridge.mjs",
    "claude-code/records.mjs",
    "claude-code/SKILL.md",
    "claude-code/.claude-plugin/plugin.json",
  ])
    writeFileSync(join(sourceRoot, file), "{}");
  const env = { HOME: home, PATH: bin };
  const options = { sourceRoot, home, env };
  const binary = (name, version = found[name].version, folder = bin) => {
    mkdirSync(folder, { recursive: true });
    const path = join(folder, name);
    writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o755 });
    return path;
  };
  const cli = (args = [], extra = {}) =>
    spawnSync(process.execPath, [join(sourceRoot, "scripts/install.mjs"), ...args], {
      env: { ...env, ...extra },
      encoding: "utf8",
      timeout: 10000,
    });
  return { dir, home, sourceRoot, bin, env, options, binary, cli };
}

for (const agents of [[], ["pi"], ["claude"], ["pi", "claude"]]) {
  test(`installer detection/automatic choice: ${agents.join("+") || "neither"}`, async (t) => {
    const f = fixture(t);
    agents.forEach((name) => f.binary(name));
    const detected = discoverAgents(f.options);
    assert.deepEqual(Object.keys(detected), agents);
    if (!agents.length) {
      await assert.rejects(chooseAgents(detected), /Neither Pi nor Claude/);
      const result = f.cli();
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Neither Pi nor Claude/);
      assert.deepEqual(readdirSync(f.home), []);
      assert.equal(existsSync(join(f.sourceRoot, "config.json")), false);
    } else if (agents.length === 1) {
      assert.deepEqual(await chooseAgents(detected), agents);
      const result = f.cli();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(existsSync(join(f.home, ".pi/agent/settings.json")), agents.includes("pi"));
      assert.equal(existsSync(join(f.home, ".claude/skills/translator")), agents.includes("claude"));
    } else {
      await assert.rejects(chooseAgents(detected), /non-interactive/);
      assert.deepEqual(await chooseAgents(detected, { yes: true }), agents);
      const result = f.cli();
      assert.equal(result.status, 1);
      assert.deepEqual(readdirSync(f.home), []);
      assert.equal(f.cli(["--yes"]).status, 0);
    }
  });
}

for (const [answer, expected] of [
  ["1", ["pi"]],
  ["2", ["claude"]],
  ["3", ["pi", "claude"]],
  ["0", []],
  [" both ", ["pi", "claude"]],
]) {
  test(`interactive agent choice ${answer}`, async () => {
    assert.deepEqual(await chooseAgents(found, { ask: async () => answer }), expected);
  });
}

test("invalid choices, unavailable agents, unsupported versions, and malformed arguments fail", async () => {
  await assert.rejects(chooseAgents(found, { ask: async () => "wrong" }), /Invalid selection/);
  await assert.rejects(chooseAgents({ pi: found.pi }, { agent: "both" }), /claude is not installed/);
  for (const version of [null, "0.99.1", "1.6.1", "1.7.0"])
    await assert.rejects(chooseAgents({ pi: { version } }), /required/);
  for (const version of ["2.1.100", "2.1.333"]) await assert.rejects(chooseAgents({ claude: { version } }), /required/);
  for (const args of [["--wat"], ["--agent"], ["--agent", "codex"], ["--pi-dir", "--yes"], ["--yes", "--yes"]])
    assert.throws(() => parseArgs(args));
  assert.equal(atLeast("22.19.0", "22.19.0"), true);
  assert.equal(atLeast("22.18.9", "22.19.0"), false);
  assert.equal(atLeast("24.0.0", "22.19.0"), true);
});

test("managed paths, executability, and version probes are checked", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.bin, "pi"), "not executable", { mode: 0o644 });
  f.binary("pi", "1.8.0", join(f.home, ".pi/agent/bin"));
  f.binary("claude", "2.1.334", join(f.home, ".local/bin"));
  assert.equal(discoverAgents(f.options).pi.version, "1.8.0");
  assert.equal(discoverAgents(f.options).claude.version, "2.1.334");
  f.binary("pi", "garbage");
  chmodSync(join(f.bin, "pi"), 0o755);
  assert.equal(discoverAgents(f.options).pi.version, null, "Do not silently bypass a broken PATH installation");
});

test("both installed supports each explicit selection without touching the other agent", (t) => {
  for (const agent of ["pi", "claude", "both"]) {
    const f = fixture(t);
    f.binary("pi");
    f.binary("claude");
    const result = f.cli(["--agent", agent]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(f.home, ".pi")), agent !== "claude");
    assert.equal(existsSync(join(f.home, ".claude")), agent !== "pi");
  }
});

test("dry run and help never write, including config and backups", (t) => {
  const f = fixture(t);
  assert.equal(f.cli(["--help"]).status, 0);
  f.binary("pi");
  f.binary("claude");
  const result = f.cli(["--agent", "both", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No changes made/);
  assert.deepEqual(readdirSync(f.home), []);
  assert.equal(existsSync(join(f.sourceRoot, "config.json")), false);
});

test("installation is idempotent and preserves unknown settings, config, history, permissions, and backups", (t) => {
  const f = fixture(t);
  const settingsPath = join(f.home, ".pi/agent/settings.json");
  mkdirSync(dirname(settingsPath), { recursive: true });
  const old = '{ "defaultModel": "keep", "extensions": ["other.ts"], "custom": {"a": 1} }\n';
  writeFileSync(settingsPath, old, { mode: 0o640 });
  const config = '{"enabled":false,"customPreference":"keep"}\n';
  writeFileSync(join(f.sourceRoot, "config.json"), config);
  mkdirSync(join(f.sourceRoot, "history"));
  writeFileSync(join(f.sourceRoot, "history/input.jsonl"), "private history bytes");
  const plan = buildPlan(["pi", "claude"], f.options);
  applyPlan(plan);
  const settings = JSON.parse(readFileSync(settingsPath));
  assert.deepEqual(settings, {
    defaultModel: "keep",
    extensions: ["other.ts", join(f.home, ".agents/hooks/translator/pi/index.ts")],
    custom: { a: 1 },
  });
  const backup = plan.operations.find((op) => op.path === settingsPath).backup;
  assert.equal(readFileSync(backup, "utf8"), old);
  assert.equal(statSync(backup).mode & 0o777, 0o600);
  assert.equal(statSync(settingsPath).mode & 0o777, 0o640);
  assert.equal(readFileSync(join(f.sourceRoot, "config.json"), "utf8"), config);
  assert.equal(readFileSync(join(f.sourceRoot, "history/input.jsonl"), "utf8"), "private history bytes");
  assert.equal(
    realpathSync(join(f.home, ".claude/skills/translator")),
    realpathSync(join(f.sourceRoot, "claude-code")),
  );
  assert.equal(realpathSync(join(f.home, ".local/bin/translator")), realpathSync(join(f.sourceRoot, "control.mjs")));
  assert.deepEqual(buildPlan(["pi", "claude"], f.options).operations, []);
});

test("legacy Pi paths migrate and deduplicate without a root-level hook shim", (t) => {
  const f = fixture(t);
  const settingsPath = join(f.home, ".pi/agent/settings.json");
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(
    settingsPath,
    JSON.stringify({
      extensions: [
        "~/.agents/hooks/translator/pi.ts",
        join(f.sourceRoot, "pi.ts"),
        join(f.sourceRoot, "pi/index.ts"),
        "+~/.agents/hooks/translator/pi",
        "unrelated.ts",
      ],
    }),
  );
  applyPlan(buildPlan(["pi"], f.options));
  assert.deepEqual(JSON.parse(readFileSync(settingsPath)).extensions, [
    "unrelated.ts",
    join(f.home, ".agents/hooks/translator/pi/index.ts"),
  ]);
  assert.equal(existsSync(join(f.sourceRoot, "pi.ts")), false);
});

test("custom config directories, shared skills symlinks, and symlinked settings are respected", (t) => {
  const f = fixture(t);
  const piDir = join(f.home, "custom pi"),
    claudeDir = join(f.home, "claude account two");
  const actualSettings = join(f.home, "dotfiles/pi.json"),
    actualSkills = join(f.home, "shared skills");
  for (const dir of [piDir, claudeDir, dirname(actualSettings), actualSkills]) mkdirSync(dir, { recursive: true });
  writeFileSync(actualSettings, '{"theme":"keep"}\n');
  symlinkSync(actualSettings, join(piDir, "settings.json"));
  symlinkSync(actualSkills, join(claudeDir, "skills"));
  const options = {
    ...f.options,
    env: {
      ...f.env,
      PI_CODING_AGENT_DIR: piDir,
      CLAUDE_CONFIG_DIR: claudeDir,
      TRANSLATOR_CONFIG: join(f.home, "custom/config.json"),
    },
  };
  applyPlan(buildPlan(["pi", "claude"], options));
  assert.equal(lstatSync(join(piDir, "settings.json")).isSymbolicLink(), true);
  assert.equal(JSON.parse(readFileSync(actualSettings)).theme, "keep");
  assert.equal(existsSync(join(actualSkills, "translator")), true);
  assert.equal(existsSync(join(f.home, "custom/config.json")), true);
  assert.equal(existsSync(join(f.home, ".pi")), false);
  assert.equal(existsSync(join(f.home, ".claude")), false);
});

for (const conflict of [
  ".agents/hooks/translator",
  ".local/bin/translator",
  ".claude/skills/translator",
  ".claude/skills",
]) {
  test(`preflight refuses conflicting path without partial installation: ${conflict}`, (t) => {
    const f = fixture(t),
      path = join(f.home, conflict);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "DO NOT REPLACE");
    assert.throws(() => buildPlan(["pi", "claude"], f.options), /Conflicting|not a directory|ENOTDIR/);
    assert.equal(readFileSync(path, "utf8"), "DO NOT REPLACE");
    assert.equal(existsSync(join(f.home, ".pi/agent/settings.json")), false);
    assert.equal(existsSync(join(f.sourceRoot, "config.json")), false);
  });
}

test("dangling symlink conflicts are not overwritten", (t) => {
  const f = fixture(t),
    link = join(f.home, ".agents/hooks/translator");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync("/missing/unrelated", link);
  assert.throws(() => buildPlan(["pi"], f.options), /Conflicting/);
  assert.equal(readlinkSync(link), "/missing/unrelated");
});

for (const value of ["{ broken", "[]", '{"extensions":"wrong"}', '{"extensions":[null]}']) {
  test(`invalid Pi settings are preserved: ${value}`, (t) => {
    const f = fixture(t),
      path = join(f.home, ".pi/agent/settings.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
    assert.throws(() => buildPlan(["pi", "claude"], f.options));
    assert.equal(readFileSync(path, "utf8"), value);
    assert.equal(existsSync(join(f.home, ".agents")), false);
  });
}

test("invalid translation config also fails before any writes", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.sourceRoot, "config.json"), '{"enabled":"yes"}');
  assert.throws(() => buildPlan(["pi"], f.options), /boolean/);
  assert.deepEqual(readdirSync(f.home), []);
});

test("a late filesystem failure rolls back links, created files, directories and original settings", (t) => {
  const f = fixture(t),
    path = join(f.home, ".pi/agent/settings.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"theme":"preserve"}\n');
  const plan = buildPlan(["pi", "claude"], f.options);
  assert.throws(
    () =>
      applyPlan(plan, {
        beforeOperation: (op) => {
          if (op.path.endsWith("skills/translator")) throw new Error("simulated disk failure");
        },
      }),
    /rolled back/,
  );
  assert.equal(readFileSync(path, "utf8"), '{"theme":"preserve"}\n');
  assert.deepEqual(readdirSync(dirname(path)), ["settings.json"]);
  assert.deepEqual(readdirSync(f.home), [".pi"]);
  assert.equal(existsSync(join(f.sourceRoot, "config.json")), false);
});

test("concurrent settings changes abort rather than overwriting the newer contents", (t) => {
  const f = fixture(t),
    path = join(f.home, ".pi/agent/settings.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{}\n");
  const plan = buildPlan(["pi"], f.options);
  writeFileSync(path, '{"changed":true}\n');
  assert.throws(() => applyPlan(plan), /Path changed/);
  assert.equal(readFileSync(path, "utf8"), '{"changed":true}\n');
  assert.equal(existsSync(join(f.home, ".agents")), false);
});

for (const phase of ["backup", "replacement"]) {
  test(`a noncooperating writer during ${phase} creation is detected before rename`, (t) => {
    const f = fixture(t),
      path = join(f.home, ".pi/agent/settings.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{"theme":"original"}\n');
    const plan = buildPlan(["pi"], f.options);
    const newer = '{"theme":"external change"}\n';
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const write = fs.writeFileSync;
      let injected = false;
      fs.writeFileSync = (path, ...args) => {
        const result = write(path, ...args);
        if (!injected && [process.env.SETTINGS, process.env.CANONICAL_SETTINGS].some((prefix) => String(path).startsWith(prefix + ".")) && String(path).endsWith(".tmp") &&
            String(path).includes(".bak.") === (process.env.PHASE === "backup")) {
          injected = true;
          write(process.env.SETTINGS, process.env.NEWER);
        }
        return result;
      };
      syncBuiltinESMExports();
      const { applyPlan } = await import(${JSON.stringify(new URL("../scripts/install.mjs", import.meta.url).href)});
      try { applyPlan(JSON.parse(process.env.PLAN)); }
      catch (error) { console.error(error.message); process.exitCode = 1; }
      if (!injected) throw new Error("Fault injection did not run");
    `,
      ],
      {
        env: {
          ...f.env,
          PLAN: JSON.stringify(plan),
          SETTINGS: path,
          CANONICAL_SETTINGS: realpathSync(path),
          PHASE: phase,
          NEWER: newer,
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Path changed/);
    assert.equal(readFileSync(path, "utf8"), newer);
    assert.equal(existsSync(join(f.home, ".agents")), false);
    assert.equal(existsSync(join(f.sourceRoot, "config.json")), false);
    assert.equal(
      readdirSync(dirname(path)).some((entry) => entry.endsWith(".tmp") || entry.endsWith(".lock")),
      false,
    );
  });
}

test("failed rollback retains the original backup and reports its exact recovery path", (t) => {
  const f = fixture(t),
    path = join(f.home, ".pi/agent/settings.json");
  mkdirSync(dirname(path), { recursive: true });
  const original = '{"theme":"original"}\n',
    newer = '{"theme":"external change"}\n';
  writeFileSync(path, original);
  const plan = buildPlan(["pi", "claude"], f.options);
  const { backup } = plan.operations.find((op) => op.path === path);
  assert.throws(
    () =>
      applyPlan(plan, {
        beforeOperation: (op) => {
          if (op.path.endsWith("skills/translator")) {
            writeFileSync(path, newer);
            throw new Error("injected late failure");
          }
        },
      }),
    (error) => {
      assert.match(error.message, /Cannot roll back externally changed file/);
      assert.ok(error.message.includes(backup), error.message);
      assert.match(error.message, /incomplete/i);
      return true;
    },
  );
  assert.equal(readFileSync(path, "utf8"), newer);
  assert.equal(readFileSync(backup, "utf8"), original);
  assert.equal(statSync(backup).mode & 0o777, 0o600);
  assert.equal(existsSync(join(f.home, ".agents")), false);
  assert.equal(existsSync(join(f.sourceRoot, "config.json")), false);
});

test("mutation while preparing a rollback also retains the backup and external file", (t) => {
  const f = fixture(t),
    path = join(f.home, ".pi/agent/settings.json");
  mkdirSync(dirname(path), { recursive: true });
  const original = '{"theme":"original"}\n',
    newer = '{"theme":"changed during restore"}\n';
  writeFileSync(path, original);
  const plan = buildPlan(["pi", "claude"], f.options);
  const { backup } = plan.operations.find((op) => op.path === path);
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const write = fs.writeFileSync;
    let replacements = 0;
    fs.writeFileSync = (path, ...args) => {
      const result = write(path, ...args);
      if (String(path).startsWith(process.env.SETTINGS + ".") && String(path).endsWith(".tmp") && !String(path).includes(".bak.")) {
        if (++replacements === 2) write(process.env.SETTINGS, process.env.NEWER);
      }
      return result;
    };
    syncBuiltinESMExports();
    const { applyPlan } = await import(${JSON.stringify(new URL("../scripts/install.mjs", import.meta.url).href)});
    try { applyPlan(JSON.parse(process.env.PLAN), { beforeOperation: (op) => {
      if (op.path.endsWith("skills/translator")) throw new Error("injected late failure");
    } }); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
    if (replacements !== 2) throw new Error("Restore fault injection did not run");
  `,
    ],
    {
      env: { ...f.env, PLAN: JSON.stringify(plan), SETTINGS: realpathSync(path), NEWER: newer },
      encoding: "utf8",
      timeout: 10000,
    },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Cannot roll back externally changed file/);
  assert.match(result.stderr, /rollback incomplete/);
  assert.ok(result.stderr.includes(backup), result.stderr);
  assert.equal(readFileSync(path, "utf8"), newer);
  assert.equal(readFileSync(backup, "utf8"), original);
  assert.equal(
    readdirSync(dirname(path)).some((entry) => entry.endsWith(".tmp") || entry.endsWith(".lock")),
    false,
  );
});

for (const symlink of [false, true]) {
  test(
    `installer waits for real Pi settings storage, then rejects a changed plan${symlink ? " through a settings symlink" : ""}`,
    hostTest,
    async (t) => {
      const f = fixture(t),
        piDir = join(f.home, ".pi/agent"),
        path = join(piDir, "settings.json");
      mkdirSync(piDir, { recursive: true });
      if (symlink) {
        mkdirSync(join(f.home, "dotfiles"));
        writeFileSync(join(f.home, "dotfiles/settings.json"), "{}\n");
        symlinkSync("../../dotfiles/settings.json", path);
      } else writeFileSync(path, "{}\n");
      const plan = buildPlan(["pi"], f.options);
      const ready = join(f.dir, "host-ready"),
        gate = join(f.dir, "release-host"),
        waiting = join(f.dir, "installer-waiting");
      const host = launch(
        t,
        `
      import fs from "node:fs";
      import { FileSettingsStorage } from ${JSON.stringify(settingsStorageUrl)};
      new FileSettingsStorage(process.env.HOME, process.env.PI_DIR).withLock("global", (current) => {
        fs.writeFileSync(process.env.READY, "locked");
        const deadline = Date.now() + 10000, pause = new Int32Array(new SharedArrayBuffer(4));
        while (!fs.existsSync(process.env.GATE)) {
          if (Date.now() > deadline) throw new Error("Host barrier timed out");
          Atomics.wait(pause, 0, 0, 10);
        }
        return JSON.stringify({ ...JSON.parse(current), theme: "Pi wrote first" });
      });
    `,
        { ...f.env, PI_DIR: piDir, READY: ready, GATE: gate },
      );
      await waitForFile(ready);
      const installer = launch(
        t,
        `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const mkdir = fs.mkdirSync;
      fs.mkdirSync = (path, ...args) => {
        try { return mkdir(path, ...args); }
        catch (error) {
          if (error.code === "EEXIST" && String(path).endsWith(".lock")) fs.writeFileSync(process.env.WAITING, "waiting");
          throw error;
        }
      };
      syncBuiltinESMExports();
      const { applyPlan } = await import(${JSON.stringify(new URL("../scripts/install.mjs", import.meta.url).href)});
      try { applyPlan(JSON.parse(process.env.PLAN)); }
      catch (error) { console.error(error.message); process.exitCode = 1; }
    `,
        { ...f.env, PLAN: JSON.stringify(plan), WAITING: waiting },
      );
      try {
        await waitForFile(waiting);
      } finally {
        writeFileSync(gate, "release");
      }
      const [hostResult, installerResult] = await Promise.all([host, installer]);
      assert.equal(hostResult.status, 0, hostResult.stderr);
      assert.equal(installerResult.status, 1, installerResult.stderr);
      assert.match(installerResult.stderr, /Path changed during installation/);
      assert.deepEqual(JSON.parse(readFileSync(path)), { theme: "Pi wrote first" });
      assert.equal(lstatSync(path).isSymbolicLink(), symlink);
      assert.equal(existsSync(join(f.home, ".agents")), false);
      assert.equal(existsSync(join(f.sourceRoot, "config.json")), false);
      assert.equal(existsSync(`${path}.lock`), false);
      assert.equal(existsSync(`${realpathSync(path)}.lock`), false);
    },
  );
}

test(
  "installer holds both Pi settings locks through the final temporary write, including stale-lock protection",
  hostTest,
  (t) => {
    const f = fixture(t),
      piDir = join(f.home, ".pi/agent"),
      path = join(piDir, "settings.json"),
      targetDir = join(f.home, "dotfiles");
    mkdirSync(piDir, { recursive: true });
    mkdirSync(targetDir);
    writeFileSync(join(targetDir, "settings.json"), '{"theme":"original"}\n');
    symlinkSync("../../dotfiles/settings.json", path);
    const plan = buildPlan(["pi"], f.options);
    const hostScript = `
    import { FileSettingsStorage } from ${JSON.stringify(settingsStorageUrl)};
    try {
      new FileSettingsStorage(process.env.HOME, process.env.PI_DIR).withLock("global", () => '{"theme":"must not write"}');
    } catch (error) { console.log(error.code); process.exitCode = 75; }
  `;
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import fs from "node:fs";
    import { spawnSync } from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const write = fs.writeFileSync;
    let checked = false;
    fs.writeFileSync = (path, ...args) => {
      const result = write(path, ...args);
      if (!checked && String(path).startsWith(process.env.TARGET + ".") && String(path).endsWith(".tmp") && !String(path).includes(".bak.")) {
        checked = true;
        for (const stale of [false, true]) {
          if (stale) for (const lock of [process.env.SETTINGS + ".lock", process.env.TARGET + ".lock"]) fs.utimesSync(lock, new Date(0), new Date(0));
          for (const piDir of JSON.parse(process.env.PI_DIRS)) {
            const probe = spawnSync(process.execPath, ["--input-type=module", "-e", process.env.HOST_SCRIPT], {
              env: { ...process.env, PI_DIR: piDir }, encoding: "utf8", timeout: 5000,
            });
            if (probe.status !== 75 || probe.stdout.trim() !== (stale ? "ENOTEMPTY" : "ELOCKED")) {
              throw new Error("Pi bypassed installer lock: " + JSON.stringify(probe));
            }
          }
        }
      }
      return result;
    };
    syncBuiltinESMExports();
    const { applyPlan } = await import(${JSON.stringify(new URL("../scripts/install.mjs", import.meta.url).href)});
    applyPlan(JSON.parse(process.env.PLAN));
    if (!checked) throw new Error("Lock probe did not run");
  `,
      ],
      {
        env: {
          ...f.env,
          PLAN: JSON.stringify(plan),
          SETTINGS: path,
          TARGET: realpathSync(path),
          PI_DIRS: JSON.stringify([piDir, targetDir]),
          HOST_SCRIPT: hostScript,
        },
        encoding: "utf8",
        timeout: 15000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(path)).theme, "original");
    assert.equal(JSON.parse(readFileSync(path)).extensions.length, 1);
    assert.equal(lstatSync(path).isSymbolicLink(), true);
    assert.equal(existsSync(`${path}.lock`), false);
    assert.equal(existsSync(`${realpathSync(path)}.lock`), false);
  },
);

test("installer module can be imported from stdin without running its main", (t) => {
  const f = fixture(t);
  const result = spawnSync(process.execPath, ["--input-type=module", "-"], {
    input: `await import(${JSON.stringify(new URL("../scripts/install.mjs", import.meta.url).href)});`,
    env: f.env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(readdirSync(f.home), []);
});

test("one-click shell entry works from an unrelated directory with spaces and an explicit config directory", (t) => {
  const f = fixture(t);
  f.binary("pi");
  symlinkSync(process.execPath, join(f.bin, "node"));
  const piDir = join(f.home, "selected pi config");
  const result = spawnSync("/bin/bash", [join(f.sourceRoot, "install.sh"), "--pi-dir", piDir], {
    cwd: f.home,
    env: { ...f.env, PATH: f.bin + ":/usr/bin:/bin" },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(piDir, "settings.json")));
  assert.equal(existsSync(join(f.home, ".claude")), false);
  assert.equal(existsSync(join(f.home, ".pi")), false);
});

test("shell entry point reports missing Node without modifying the machine", (t) => {
  const f = fixture(t);
  const result = spawnSync("/bin/bash", [join(f.sourceRoot, "install.sh")], { env: f.env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Node.js >=22.19/);
  assert.deepEqual(readdirSync(f.home), []);
});
