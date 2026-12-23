import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { configure } from "../control.mjs";
import { loadConfig, THINKING_LEVELS } from "../shared/core.mjs";
import { appendRecord, CONTRACT, createHistory, readRecords } from "../shared/history.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "translation-controls-"));
  const old = process.env.TRANSLATOR_CONFIG,
    disabled = process.env.TRANSLATOR_DISABLE;
  const path = join(dir, "config.json");
  process.env.TRANSLATOR_CONFIG = path;
  delete process.env.TRANSLATOR_DISABLE;
  t.after(() => {
    if (old === undefined) delete process.env.TRANSLATOR_CONFIG;
    else process.env.TRANSLATOR_CONFIG = old;
    if (disabled === undefined) delete process.env.TRANSLATOR_DISABLE;
    else process.env.TRANSLATOR_DISABLE = disabled;
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, path };
}

test("global command changes every feature independently, preserves permissions/unknown fields, and makes status read-only", (t) => {
  const { path } = fixture(t);
  writeFileSync(path, '{"custom":"preserve","provider":"test","model":"fast"}\n', { mode: 0o640 });
  for (const [feature, field] of Object.entries({
    input: "enabled",
    instruction: "appendLanguageInstruction",
    output: "outputEnabled",
    cache: "cacheEnabled",
  })) {
    configure([feature, "on"]);
    assert.equal(JSON.parse(readFileSync(path))[field], true);
    configure([feature, "off"]);
    assert.equal(JSON.parse(readFileSync(path))[field], false);
    configure([feature]);
    assert.equal(JSON.parse(readFileSync(path))[field], true);
    configure([feature, "toggle"]);
    assert.equal(JSON.parse(readFileSync(path))[field], false);
    const before = readFileSync(path, "utf8");
    configure([feature, "status"]);
    configure(["status"]);
    configure([]);
    assert.equal(readFileSync(path, "utf8"), before);
  }
  assert.equal(JSON.parse(readFileSync(path)).custom, "preserve");
  assert.equal(statSync(path).mode & 0o777, 0o640);
});

test("global command rejects malformed arguments without modifying config", (t) => {
  const { path } = fixture(t);
  writeFileSync(path, "{}\n");
  for (const args of [
    ["unknown"],
    ["status", "on"],
    ["input", "bad"],
    ["input", "on", "extra"],
    ["--host"],
    ["--host", ""],
    ["--host", "other"],
    ["--host=Pi"],
    ["--host", "pi", "status", "extra"],
    ["--host", "pi", "input", ""],
    ["--host", "pi", "thinking", "off"],
    ["--host", "claude", "model", "bad id"],
    ["--host", "pi", "model", "alias"],
    ["--host", "pi", "model", "provider/"],
    ["--host", "pi", "model", "provider//model"],
    ["--host", "claude", "reset", "typo"],
    ["--host", "pi", "help", "extra"],
    ["input", "on", "--host", "pi"],
    ["__proto__"],
    ["constructor", "on"],
  ])
    assert.throws(() => configure(args));
  assert.equal(readFileSync(path, "utf8"), "{}\n");
});

test("global command refuses invalid config without changing bytes or leaking a lock", (t) => {
  const { dir, path } = fixture(t);
  for (const bytes of [
    "{broken",
    "[]",
    "null",
    '{"enabled":"yes"}',
    '{"provider":"unpaired"}',
    '{"hosts":[]}',
    '{"hosts":{"pi":{"thinkingLevel":"off"}}}',
    '{"hosts":{"claude":{"enabled":"yes"}}}',
    '{"provider":"common","model":"pin","hosts":{"pi":{"model":"partial"}}}',
  ]) {
    writeFileSync(path, bytes, { mode: 0o640 });
    assert.throws(() => configure(["instruction", "on"]));
    assert.throws(() => configure(["--host", "pi", "output", "on"]));
    assert.throws(() => configure(["--host", "claude", "reset"]));
    assert.equal(readFileSync(path, "utf8"), bytes);
    assert.equal(statSync(path).mode & 0o777, 0o640);
    assert.deepEqual(readdirSync(dir), ["config.json"]);
  }
});

test("global command preserves relative config symlinks and shared directory aliases", (t) => {
  const { dir, path } = fixture(t);
  mkdirSync(join(dir, "dotfiles"));
  const target = join(dir, "dotfiles/translation.json");
  writeFileSync(target, '{"custom":"keep"}\n', { mode: 0o640 });
  symlinkSync("dotfiles/translation.json", path);
  symlinkSync("dotfiles", join(dir, "shared"));
  configure(["instruction", "on"]);
  process.env.TRANSLATOR_CONFIG = join(dir, "shared/translation.json");
  configure(["output", "on"]);
  assert.equal(lstatSync(path).isSymbolicLink(), true);
  assert.equal(readlinkSync(path), "dotfiles/translation.json");
  assert.deepEqual(JSON.parse(readFileSync(target)), {
    custom: "keep",
    appendLanguageInstruction: true,
    outputEnabled: true,
  });
  assert.equal(statSync(target).mode & 0o777, 0o640);
});

test("host status/help and model/thinking queries show all defaults without creating a config or lock", (t) => {
  const { dir } = fixture(t);
  for (const host of ["pi", "claude"])
    for (const query of [
      [],
      ["status"],
      ["input", "status"],
      ["cache", "status"],
      ["model"],
      ["model", "status"],
      ["thinking"],
    ]) {
      const text = configure(["--host", host, ...query]);
      assert.match(text, /Translator: Input ON · Instruction OFF · Output OFF · History reuse ON/);
      assert.match(text, /Model: follow/);
      assert.match(text, /Thinking: medium/);
      assert.ok(text.includes(`Scope: hosts.${host}`));
      assert.match(text, /none \(inherited\)/);
    }
  assert.match(configure(["--help"]), /model follow explicitly overrides an inherited pin/);
  assert.match(configure(["--host=pi", "help"]), /reset all removes all known defaults/);
  assert.deepEqual(readdirSync(dir), []);
});

test("host commands persist all five defaults and cache independently, leaving legacy common settings intact", (t) => {
  const { path } = fixture(t);
  const common = {
    enabled: true,
    appendLanguageInstruction: false,
    outputEnabled: false,
    cacheEnabled: true,
    provider: "common",
    model: "pin",
    claudeModel: "common-native",
    thinkingLevel: "medium",
    custom: { keep: [1] },
  };
  writeFileSync(path, JSON.stringify(common) + "\n", { mode: 0o640 });
  const fields = {
    input: "enabled",
    instruction: "appendLanguageInstruction",
    output: "outputEnabled",
    cache: "cacheEnabled",
  };
  for (const [feature, field] of Object.entries(fields)) {
    for (const host of ["pi", "claude"]) {
      const prefix = ["--host", host, feature];
      configure([...prefix, "on"]);
      assert.equal(loadConfig(path, host)[field], true);
      configure([...prefix, "off"]);
      assert.equal(loadConfig(path, host)[field], false);
      configure(prefix);
      assert.equal(loadConfig(path, host)[field], true);
      configure([...prefix, "toggle"]);
      assert.equal(loadConfig(path, host)[field], false);
      const before = readFileSync(path, "utf8");
      configure([...prefix, "status"]);
      assert.equal(readFileSync(path, "utf8"), before);
    }
    configure(["--host", "pi", feature, "on"]);
    assert.equal(loadConfig(path, "claude")[field], false);
  }
  configure(["--host", "pi", "model", "provider/org/model"]);
  configure(["--host", "claude", "model", "sonnet[1m]"]);
  for (const level of THINKING_LEVELS) {
    configure(["--host", "pi", "thinking", level]);
    assert.equal(loadConfig(path, "pi").thinkingLevel, level);
  }
  configure(["--host=claude", "thinking", "low"]);
  const pi = loadConfig(path, "pi"),
    claude = loadConfig(path, "claude");
  assert.equal(pi.provider, "provider");
  assert.equal(pi.model, "org/model");
  assert.equal(pi.thinkingLevel, "max");
  assert.equal(claude.claudeModel, "sonnet[1m]");
  assert.equal(claude.thinkingLevel, "low");
  const { hosts, ...unchanged } = JSON.parse(readFileSync(path));
  assert.deepEqual(unchanged, common);
  assert.equal(Object.hasOwn(hosts.pi, "claudeModel"), false);
  assert.equal(Object.hasOwn(hosts.claude, "provider"), false);
  assert.match(configure(["--host", "pi"]), /Model: provider\/org\/model/);
  assert.match(configure(["--host", "claude"]), /Model: sonnet\[1m\]/);
  assert.equal(statSync(path).mode & 0o777, 0o640);
});

test("model follow overrides common pins; inherit and reset restore live inheritance without touching the other host", (t) => {
  const { path } = fixture(t);
  writeFileSync(
    path,
    JSON.stringify({
      provider: "common",
      model: "pin",
      claudeModel: "common-native",
      thinkingLevel: "low",
      hosts: { pi: { note: "keep" }, claude: { outputEnabled: true } },
    }),
  );
  configure(["--host", "pi", "model", "follow"]);
  configure(["--host", "claude", "model", "follow"]);
  assert.equal(loadConfig(path, "pi").model, null);
  assert.equal(loadConfig(path, "claude").claudeModel, null);
  configure(["--host", "pi", "model", "inherit"]);
  configure(["--host", "claude", "reset", "model"]);
  assert.equal(loadConfig(path, "pi").model, "pin");
  assert.equal(loadConfig(path, "claude").claudeModel, "common-native");
  configure(["model", "changed/common"]);
  configure(["thinking", "high"]);
  assert.equal(loadConfig(path, "pi").model, "common");
  assert.equal(loadConfig(path, "claude").thinkingLevel, "high");
  configure(["--host", "pi", "thinking", "max"]);
  configure(["--host", "pi", "output", "on"]);
  configure(["--host", "pi", "reset"]);
  assert.deepEqual(JSON.parse(readFileSync(path)).hosts, { pi: { note: "keep" }, claude: { outputEnabled: true } });
  assert.equal(loadConfig(path, "pi").thinkingLevel, "high");
  assert.match(configure(["--host", "pi", "status"]), /none \(inherited\)/);
  configure(["thinking", "inherit"]);
  assert.equal(loadConfig(path, "pi").thinkingLevel, "medium");
  configure(["model", "follow"]);
  assert.equal(loadConfig(path).model, null);
  assert.equal(
    loadConfig(path).claudeModel,
    "common-native",
    "The unscoped model command controls only the common Pi pin",
  );
});

test("Claude model commands target its configured backend, never the Pi host's defaults", (t) => {
  const { path } = fixture(t);
  writeFileSync(
    path,
    JSON.stringify({
      claudeModel: "native-pin",
      provider: "common",
      model: "pin",
      hosts: { claude: { claudeBackend: "pi" }, pi: { provider: "pi", model: "only-pi" } },
    }),
  );
  assert.throws(() => configure(["--host", "claude", "model", "sonnet"]), /provider\/model/);
  configure(["--host", "claude", "model", "fixture/sonnet"]);
  assert.deepEqual(JSON.parse(readFileSync(path)).hosts.claude, {
    claudeBackend: "pi",
    provider: "fixture",
    model: "sonnet",
  });
  assert.equal(loadConfig(path, "pi").model, "only-pi");
  assert.equal(loadConfig(path, "claude").claudeModel, "native-pin");
  configure(["--host", "claude", "model", "follow"]);
  assert.match(configure(["--host", "claude"]), /Model: follow \(Pi configured default\)/);
  assert.equal(loadConfig(path, "claude").model, null);
  configure(["--host", "claude", "model", "inherit"]);
  assert.equal(loadConfig(path, "claude").model, "pin");
});

test("input lock is visible and legacy effective-value toggles still permit explicit persisted on/off defaults", (t) => {
  const { path } = fixture(t);
  process.env.TRANSLATOR_DISABLE = "1";
  for (const prefix of [[], ["--host", "pi"], ["--host", "claude"]]) {
    const saved = () => {
      const raw = JSON.parse(readFileSync(path));
      return prefix.length ? raw.hosts[prefix[1]].enabled : raw.enabled;
    };
    const text = configure([...prefix, "input", "on"]);
    assert.match(text, /Input LOCKED/);
    assert.match(text, /locked OFF by TRANSLATOR_DISABLE=1/);
    assert.equal(saved(), true);
    configure([...prefix, "input", "toggle"]);
    assert.equal(saved(), true, "Legacy toggle reads the effective locked OFF value");
    configure([...prefix, "input", "off"]);
    assert.equal(saved(), false, "Explicit OFF still changes the persisted default");
    configure([...prefix, "input", "toggle"]);
    assert.equal(saved(), true);
  }
  configure(["--host", "pi", "output", "on"]);
  assert.equal(loadConfig(path, "pi").enabled, false);
  assert.equal(loadConfig(path, "pi").outputEnabled, true);
});

test("a host-scoped write through a dangling symlink creates only its canonical target with private permissions", (t) => {
  const { dir, path } = fixture(t);
  mkdirSync(join(dir, "settings"));
  symlinkSync("settings/translator.json", path);
  configure(["--host", "claude", "thinking", "high"]);
  assert.equal(readlinkSync(path), "settings/translator.json");
  assert.deepEqual(JSON.parse(readFileSync(path)), { hosts: { claude: { thinkingLevel: "high" } } });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(dir, "settings")), ["translator.json"]);
});

for (const stage of ["write", "chmod", "rename", "link", "external-change"]) {
  test(`host defaults leave the original untouched after a ${stage} failure and clean temporary files/locks`, (t) => {
    const { dir, path } = fixture(t);
    const bytes = '{"custom":{"preserve":true},"hosts":{"pi":{"enabled":true},"claude":{"outputEnabled":true}}}\n';
    if (stage !== "link") writeFileSync(path, bytes, { mode: 0o640 });
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const stage = ${JSON.stringify(stage)}, write = fs.writeFileSync;
      const fail = () => { throw new Error("injected write failure"); };
      if (stage === "write" || stage === "external-change") fs.writeFileSync = (path, ...args) => {
        const result = write(path, ...args);
        if (String(path).endsWith(".tmp")) {
          if (stage === "write") fail();
          write(process.env.TRANSLATOR_CONFIG, '{"external":"keep"}\\n');
        }
        return result;
      };
      if (stage === "chmod") fs.chmodSync = fail;
      if (stage === "rename") fs.renameSync = fail;
      if (stage === "link") fs.linkSync = fail;
      syncBuiltinESMExports();
      const { configure } = await import(${JSON.stringify(new URL("../control.mjs", import.meta.url).href)});
      try { configure(["--host", "pi", "thinking", "high"]); process.exitCode = 2; }
      catch (error) { process.stderr.write(error.message); }
    `,
      ],
      { env: { ...process.env }, encoding: "utf8", timeout: 10000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, stage === "external-change" ? /Path changed during update/ : /injected write failure/);
    if (stage === "link") assert.equal(existsSync(path), false);
    else {
      assert.equal(readFileSync(path, "utf8"), stage === "external-change" ? '{"external":"keep"}\n' : bytes);
      assert.equal(statSync(path).mode & 0o777, 0o640);
    }
    assert.deepEqual(readdirSync(dir), stage === "link" ? [] : ["config.json"]);
  });
}

test("the installed control entry accepts host arguments without invoking a host or model", (t) => {
  const { dir, path } = fixture(t),
    entry = join(dir, "translator");
  symlinkSync(fileURLToPath(new URL("../control.mjs", import.meta.url)), entry);
  const result = spawnSync(process.execPath, [entry, "--host", "claude", "model", "sonnet"], {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Model: sonnet/);
  assert.match(result.stdout, /Scope: hosts.claude/);
  assert.deepEqual(JSON.parse(readFileSync(path)), { hosts: { claude: { claudeModel: "sonnet" } } });
});

const concurrentChanges = [
  {
    actions: [
      ["instruction", "on"],
      ["output", "on"],
    ],
    expected: { appendLanguageInstruction: true, outputEnabled: true },
  },
  {
    actions: [
      ["instruction", "toggle"],
      ["instruction", "toggle"],
    ],
    expected: {},
  },
  {
    actions: [
      ["--host", "pi", "instruction", "on"],
      ["--host", "claude", "output", "on"],
    ],
    expected: { hosts: { pi: { appendLanguageInstruction: true }, claude: { outputEnabled: true } } },
  },
  {
    actions: [
      ["--host", "pi", "instruction", "toggle"],
      ["--host", "pi", "instruction", "toggle"],
    ],
    expected: { hosts: { pi: { appendLanguageInstruction: false } } },
  },
  {
    actions: [
      ["--host", "pi", "model", "fixture/org/model"],
      ["--host", "claude", "model", "sonnet"],
    ],
    expected: { hosts: { pi: { provider: "fixture", model: "org/model" }, claude: { claudeModel: "sonnet" } } },
  },
  {
    actions: [
      ["--host", "pi", "model", "fixture/pin"],
      ["--host", "pi", "model", "follow"],
    ],
    expected: { hosts: { pi: { provider: null, model: null } } },
  },
  {
    actions: [
      ["output", "on"],
      ["--host", "pi", "input", "off"],
    ],
    expected: { outputEnabled: true, hosts: { pi: { enabled: false } } },
  },
  {
    actions: [
      ["--host", "pi", "model", "fixture/pin"],
      ["--host", "pi", "reset", "model"],
    ],
    expected: {},
  },
  {
    actions: [
      ["--host", "pi", "thinking", "high"],
      ["--host", "claude", "cache", "off"],
    ],
    expected: { hosts: { pi: { thinkingLevel: "high" }, claude: { cacheEnabled: false } } },
    missing: true,
  },
];
for (const aliases of [false, true])
  for (const { actions, expected, missing = false } of concurrentChanges) {
    test(
      `overlapping processes serialize ${JSON.stringify(actions)} via ${aliases ? "config aliases" : "the same path"}${missing ? " on first creation" : ""}`,
      { timeout: 15000 },
      async (t) => {
        const { dir, path } = fixture(t);
        const alias = join(dir, "alias.json"),
          ready = join(dir, "ready"),
          gate = join(dir, "gate"),
          contender = join(dir, "contender");
        const initial = missing
          ? {}
          : {
              custom: "keep",
              appendLanguageInstruction: false,
              hosts: { pi: { note: "keep-pi" }, claude: { note: "keep-claude" } },
            };
        if (!missing) writeFileSync(path, JSON.stringify(initial) + "\n", { mode: 0o640 });
        symlinkSync("config.json", alias);
        // Pause A after its read/temporary write. B must either encounter the lock
        // or reach its own write before A is released: no timing-based race lottery.
        const script = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { fileURLToPath } from "node:url";
      const write = fs.writeFileSync, mkdir = fs.mkdirSync;
      const pause = new Int32Array(new SharedArrayBuffer(4));
      fs.writeFileSync = (path, ...args) => {
        const result = write(path, ...args);
        if (String(path).endsWith(".tmp")) {
          if (process.env.ROLE === "A") {
            write(process.env.READY, "ready");
            const deadline = Date.now() + 10000;
            while (!fs.existsSync(process.env.GATE)) {
              if (Date.now() > deadline) throw new Error("Barrier timed out");
              Atomics.wait(pause, 0, 0, 10);
            }
          } else if (!fs.existsSync(process.env.CONTENDER)) write(process.env.CONTENDER, "writing");
        }
        return result;
      };
      fs.mkdirSync = (path, ...args) => {
        try { return mkdir(path, ...args); }
        catch (error) {
          if (error.code === "EEXIST" && process.env.ROLE === "B" && String(path).endsWith(".lock")) write(process.env.CONTENDER, "waiting");
          throw error;
        }
      };
      syncBuiltinESMExports();
      const entry = ${JSON.stringify(new URL("../control.mjs", import.meta.url).href)};
      process.argv = [process.execPath, fileURLToPath(entry), ...JSON.parse(process.env.ACTION)];
      await import(entry);
    `;
        const launch = (role, config, action) => {
          const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
            env: {
              ...process.env,
              TRANSLATOR_CONFIG: config,
              ROLE: role,
              ACTION: JSON.stringify(action),
              READY: ready,
              GATE: gate,
              CONTENDER: contender,
            },
            stdio: ["ignore", "pipe", "pipe"],
          });
          let stderr = "";
          child.stderr.on("data", (data) => {
            stderr += data;
          });
          t.after(() => {
            if (child.exitCode === null) child.kill("SIGKILL");
          });
          return new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("exit", (status, signal) => resolve({ status, signal, stderr }));
          });
        };
        const waitFor = async (marker) => {
          const deadline = Date.now() + 10000;
          while (!existsSync(marker)) {
            assert.ok(Date.now() < deadline, `Timed out waiting for ${marker}`);
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        };
        const first = launch("A", aliases ? alias : path, actions[0]);
        await waitFor(ready);
        const second = launch("B", path, actions[1]);
        try {
          await waitFor(contender);
        } finally {
          writeFileSync(gate, "release");
        }
        for (const result of await Promise.all([first, second])) assert.equal(result.status, 0, result.stderr);
        const config = JSON.parse(readFileSync(path));
        assert.deepEqual(config, {
          ...initial,
          ...expected,
          hosts: {
            pi: { ...initial.hosts?.pi, ...expected.hosts?.pi },
            claude: { ...initial.hosts?.claude, ...expected.hosts?.claude },
          },
        });
        assert.equal(lstatSync(alias).isSymbolicLink(), true);
        assert.equal(statSync(path).mode & 0o777, missing ? 0o600 : 0o640);
        assert.equal(readFileSync(contender, "utf8"), "waiting", "The contender observed the interprocess lock");
      },
    );
  }

test("control module can be imported from stdin without running its main", (t) => {
  const { path } = fixture(t);
  const result = spawnSync(process.execPath, ["--input-type=module", "-"], {
    input: `await import(${JSON.stringify(new URL("../control.mjs", import.meta.url).href)});`,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(existsSync(path), false);
});

test("cache keeps the first literal-safe translation even with residual Chinese, but replaces lost literals", (t) => {
  const { dir } = fixture(t),
    path = join(dir, "history/input.jsonl");
  const store = createHistory(path);
  const original = "请检查 报告.md 和 ./资料/说明.md，再比较 报告.md";
  const first = "Please 检查 报告.md and ./资料/说明.md, then compare 报告.md";
  store.put({ status: "translated", original, translated: first });
  store.put({ status: "translated", original, translated: first.replace("Please 检查", "Please inspect") });
  assert.equal(
    createHistory(path).get(original).translated,
    first,
    "Language differences alone do not replace a reusable entry",
  );
  assert.equal(readRecords(path).length, 1);

  const other = "请再检查 报告.md 和 报告.md";
  store.put({ status: "translated", original: other, translated: "Inspect 报告.md" });
  store.put({ status: "translated", original: other, translated: "再检查 报告.md and 报告.md" });
  assert.equal(
    createHistory(path).get(other).translated,
    "再检查 报告.md and 报告.md",
    "Literal occurrence loss does require replacement",
  );
  assert.equal(readRecords(path).length, 3, "Old records are retained rather than rewritten");
});

test("cache rejects incompatible, failed and empty entries but never language-reviews unchanged completions", (t) => {
  const { dir } = fixture(t),
    path = join(dir, "history/input.jsonl");
  const store = createHistory(path);
  for (const data of [
    { original: "输入", translated: "Input", status: "failed" },
    { original: "输入", translated: "", status: "translated" },
    { original: "输入", translated: "Input", status: "translated", contract: "obsolete" },
  ])
    store.put(data);
  assert.equal(store.get("输入"), undefined);
  appendRecord(path, { status: "translated", original: "有效", translated: "Valid", contract: CONTRACT });
  writeFileSync(path, '\n{"torn"', { flag: "a" });
  appendRecord(path, { status: "translated", original: "后来", translated: "Later", contract: CONTRACT });
  assert.equal(readRecords(path).length, 2);
  assert.equal(store.get("有效").translated, "Valid");
  assert.equal(store.get("后来").translated, "Later");
  store.put({ original: "输入", translated: "输入", status: "translated" });
  assert.equal(
    createHistory(path).get("输入").translated,
    "输入",
    "A completed echo is cached without a semantic review",
  );
});
