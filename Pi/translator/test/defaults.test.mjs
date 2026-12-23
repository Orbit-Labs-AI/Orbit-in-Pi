import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runBridge } from "../claude-code/bridge.mjs";
import { createControls, STATE_TYPE } from "../pi/controls.mjs";
import { DEFAULTS, inputLocked, loadConfig, THINKING_LEVELS, updateConfig, validateConfig } from "../shared/core.mjs";

function fixture(t, config) {
  const dir = mkdtempSync(join(tmpdir(), "translation-defaults-")),
    path = join(dir, "config.json");
  const previous = {
    TRANSLATOR_CONFIG: process.env.TRANSLATOR_CONFIG,
    TRANSLATOR_DISABLE: process.env.TRANSLATOR_DISABLE,
  };
  process.env.TRANSLATOR_CONFIG = path;
  delete process.env.TRANSLATOR_DISABLE;
  if (config !== undefined) writeFileSync(path, JSON.stringify(config) + "\n", { mode: 0o640 });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, path, read: () => JSON.parse(readFileSync(path, "utf8")) };
}

const layerFor = (layer, host) => (host ? { hosts: { [host]: layer } } : layer);
const piControls = () => createControls({ registerCommand() {}, registerShortcut() {}, on() {} });
const piContext = (patches = []) => ({
  sessionManager: { getBranch: () => patches.map((data) => ({ type: "custom", customType: STATE_TYPE, data })) },
});

test("missing config and legacy common defaults work with either host and do not write or migrate files", (t) => {
  const { dir, path } = fixture(t);
  for (const host of [undefined, "pi", "claude"]) assert.deepEqual(loadConfig(path, host), DEFAULTS);
  assert.deepEqual(readdirSync(dir), []);
  const legacy = {
    enabled: false,
    cacheEnabled: false,
    appendLanguageInstruction: true,
    outputEnabled: true,
    provider: "legacy",
    model: "org/model",
    claudeModel: "legacy-native",
    thinkingLevel: "high",
    timeoutMs: 1500,
    custom: { nested: [1, "keep"] },
  };
  const bytes = JSON.stringify(legacy, null, 4) + "\n";
  writeFileSync(path, bytes);
  for (const host of [undefined, "pi", "claude"]) assert.deepEqual(loadConfig(path, host), { ...DEFAULTS, ...legacy });
  assert.equal(readFileSync(path, "utf8"), bytes);
  assert.deepEqual(readdirSync(dir), ["config.json"]);
});

test("legacy single-null common model fields remain follow; new update patches still require an atomic pair", (t) => {
  const { path } = fixture(t);
  for (const layer of [{ provider: null }, { model: null }]) {
    writeFileSync(path, JSON.stringify(layer));
    for (const host of [undefined, "pi", "claude"]) {
      const config = loadConfig(path, host);
      assert.equal(config.provider, null);
      assert.equal(config.model, null);
    }
    updateConfig({ outputEnabled: true });
    assert.deepEqual(JSON.parse(readFileSync(path)), { ...layer, outputEnabled: true });
    assert.throws(() => updateConfig(layer), /both provider and model/);
    assert.throws(() => updateConfig(layer, { host: "pi" }), /both provider and model/);
  }
});

test("the example opts both hosts into inheritance without changing built-in values", () => {
  const example = JSON.parse(readFileSync(new URL("../config.example.json", import.meta.url), "utf8"));
  assert.deepEqual(example.hosts, { pi: {}, claude: {} });
  for (const host of [undefined, "pi", "claude"])
    assert.deepEqual(validateConfig(example, host), { ...DEFAULTS, hosts: example.hosts });
});

test("host layers override common values independently, including all five defaults and cache", (t) => {
  const common = {
    enabled: false,
    appendLanguageInstruction: false,
    outputEnabled: false,
    cacheEnabled: true,
    provider: "common",
    model: "pinned",
    claudeModel: "common-native",
    thinkingLevel: "medium",
    timeoutMs: 5000,
    custom: { nested: ["preserve"] },
  };
  const pi = {
    enabled: true,
    appendLanguageInstruction: true,
    outputEnabled: true,
    cacheEnabled: false,
    provider: "pi-only",
    model: "org/model",
    thinkingLevel: "max",
  };
  const claude = {
    enabled: false,
    appendLanguageInstruction: true,
    outputEnabled: false,
    cacheEnabled: true,
    claudeModel: "sonnet",
    thinkingLevel: "low",
    timeoutMs: null,
  };
  const raw = { ...common, hosts: { pi, claude } },
    { path } = fixture(t, raw);
  assert.deepEqual(loadConfig(path), { ...DEFAULTS, ...raw });
  assert.deepEqual(loadConfig(path, "pi"), { ...DEFAULTS, ...raw, ...pi });
  assert.deepEqual(loadConfig(path, "claude"), { ...DEFAULTS, ...raw, ...claude });
  assert.deepEqual(
    loadConfig(undefined, "pi"),
    loadConfig(path, "pi"),
    "The existing environment-selected path is still honored",
  );
  assert.deepEqual(raw.hosts.pi, pi, "Resolution never fills a partial layer with inherited values");
});

test("unknown data is preserved, never lifted out of a host layer into common runtime fields", (t) => {
  const raw = JSON.parse(
    '{"__proto__":{"safe":true},"custom":{"nested":[1]},"hosts":{"future":{"custom":true},"pi":{"custom":{"host":true},"hosts":"future metadata","outputEnabled":true},"claude":{"custom":[2]}}}',
  );
  const { path, read } = fixture(t, raw);
  const config = loadConfig(path, "pi");
  assert.deepEqual(config.custom, raw.custom);
  assert.deepEqual(config.hosts, raw.hosts);
  assert.deepEqual(config.__proto__, { safe: true });
  assert.equal({}.safe, undefined);
  updateConfig({ thinkingLevel: "high" }, { host: "pi" });
  assert.deepEqual(read(), { ...raw, hosts: { ...raw.hosts, pi: { ...raw.hosts.pi, thinkingLevel: "high" } } });
});

for (const host of [undefined, "pi", "claude"]) {
  test(`${host ?? "common"} defaults validate every known field before inheritance`, () => {
    const invalid = [
      ...["enabled", "cacheEnabled", "appendLanguageInstruction", "outputEnabled"].flatMap((key) =>
        [null, 0, "false", [], {}, undefined].map((value) => ({ [key]: value })),
      ),
      ...[0, -1, 120001, 1.5, "30000", false, undefined].map((timeoutMs) => ({ timeoutMs })),
      ...["", " ", 7, false, [], {}, undefined].map((claudeModel) => ({ claudeModel })),
      ...[null, "auto", "Pi", false, undefined].map((claudeBackend) => ({ claudeBackend })),
      ...[null, "off", "Medium", "minimal", 1, undefined].map((thinkingLevel) => ({ thinkingLevel })),
      ...["", " ", 1, [], {}, undefined].flatMap((value) => [
        { provider: value, model: "model" },
        { provider: "provider", model: value },
      ]),
    ];
    for (const layer of invalid)
      for (const selected of [undefined, "pi", "claude"]) {
        assert.throws(
          () => validateConfig(layerFor(layer, host), selected),
          undefined,
          `${host}: ${JSON.stringify(layer)}`,
        );
      }
    for (const thinkingLevel of THINKING_LEVELS)
      assert.equal(validateConfig(layerFor({ thinkingLevel }, host), host).thinkingLevel, thinkingLevel);
    for (const timeoutMs of [null, 1, 120000])
      assert.equal(validateConfig(layerFor({ timeoutMs }, host), host).timeoutMs, timeoutMs);
  });

  test(`${host ?? "common"} Pi model defaults never combine independent pins`, () => {
    for (const layer of [
      { provider: "pin" },
      { model: "pin" },
      ...(host ? [{ provider: null }, { model: null }] : []),
      { provider: null, model: "pin" },
      { provider: "pin", model: null },
    ]) {
      const raw = host ? { provider: "common", model: "common-model", ...layerFor(layer, host) } : layer;
      assert.throws(() => validateConfig(raw, host), /both provider and model/);
    }
    for (const pair of [
      { provider: "provider", model: "org/model" },
      { provider: null, model: null },
    ]) {
      const raw = host ? { provider: "common", model: "common-model", ...layerFor(pair, host) } : pair;
      const config = validateConfig(raw, host);
      assert.equal(config.provider, pair.provider);
      assert.equal(config.model, pair.model);
    }
  });
}

test("malformed containers and host selectors fail, even when a later layer would hide the error", (t) => {
  const { path } = fixture(t);
  for (const invalid of [null, [], true, 1, "pi", undefined]) {
    assert.throws(() => validateConfig(invalid), /must be an object/);
    assert.throws(() => validateConfig({ hosts: invalid }), /hosts must be an object/);
    for (const host of ["pi", "claude"])
      assert.throws(() => validateConfig({ hosts: { [host]: invalid } }, "pi"), /must be an object/);
  }
  for (const host of ["", "Pi", "claude-code", "other", null, false, {}]) {
    assert.throws(() => loadConfig(path, host), /host must be pi or claude/);
    assert.throws(() => updateConfig({ enabled: true }, { path, host }), /host must be pi or claude/);
  }
  assert.throws(
    () => validateConfig({ enabled: "bad", hosts: { pi: { enabled: true } } }, "pi"),
    /enabled must be boolean/,
  );
  assert.equal(existsSync(path), false);
});

test("shared updates preserve partial scopes, unknown fields and permissions; callbacks are isolated and locked", (t) => {
  const raw = {
    outputEnabled: true,
    provider: "common",
    model: "pin",
    custom: { untouched: true },
    hosts: { pi: { cacheEnabled: false, note: ["keep"] }, claude: { enabled: false, claudeModel: "sonnet" } },
  };
  const { path, read, dir } = fixture(t, raw);
  let calls = 0;
  const result = updateConfig(
    (effective) => {
      calls++;
      assert.equal(existsSync(`${path}.lock/owner`), true);
      assert.equal(effective.outputEnabled, true);
      assert.equal(effective.cacheEnabled, false);
      effective.custom.untouched = false;
      effective.hosts.claude.enabled = true;
      return { outputEnabled: !effective.outputEnabled, provider: null, model: null };
    },
    { host: "pi" },
  );
  assert.equal(calls, 1);
  assert.equal(result.outputEnabled, false);
  assert.equal(result.model, null);
  assert.deepEqual(read(), {
    ...raw,
    hosts: { ...raw.hosts, pi: { ...raw.hosts.pi, outputEnabled: false, provider: null, model: null } },
  });
  assert.equal(statSync(path).mode & 0o777, 0o640);
  assert.deepEqual(readdirSync(dir), ["config.json"]);
});

test("reset removes only selected defaults and restores inheritance, not a stale snapshot", (t) => {
  const { path, read } = fixture(t, {
    enabled: false,
    provider: "common",
    model: "model",
    thinkingLevel: "low",
    custom: true,
    hosts: {
      pi: { enabled: true, provider: null, model: null, thinkingLevel: "max", note: "keep" },
      claude: { outputEnabled: true },
    },
  });
  updateConfig({}, { host: "pi", reset: ["provider", "model", "enabled"] });
  assert.deepEqual(read().hosts.pi, { thinkingLevel: "max", note: "keep" });
  assert.equal(loadConfig(path, "pi").enabled, false);
  assert.equal(loadConfig(path, "pi").model, "model");
  updateConfig({ enabled: true, provider: "next", model: "next-model" });
  assert.equal(loadConfig(path, "pi").enabled, true);
  assert.equal(loadConfig(path, "pi").model, "next-model");
  updateConfig({}, { host: "pi", reset: Object.keys(DEFAULTS) });
  assert.deepEqual(read().hosts.pi, { note: "keep" });
  assert.deepEqual(read().hosts.claude, { outputEnabled: true });
  assert.equal(loadConfig(path, "pi").thinkingLevel, "low");
  updateConfig({}, { reset: Object.keys(DEFAULTS) });
  assert.deepEqual(read(), { custom: true, hosts: { pi: { note: "keep" }, claude: { outputEnabled: true } } });
  assert.equal(loadConfig(path, "pi").thinkingLevel, DEFAULTS.thinkingLevel);
});

test("no-op resets do not create config; explicit first writes are private and remove empty host sections on reset", (t) => {
  const { dir, path, read } = fixture(t);
  updateConfig({}, { host: "pi", reset: Object.keys(DEFAULTS) });
  assert.deepEqual(readdirSync(dir), []);
  updateConfig({ enabled: false }, { host: "pi" });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(read(), { hosts: { pi: { enabled: false } } });
  const before = statSync(path);
  updateConfig({ enabled: false }, { host: "pi" });
  assert.equal(statSync(path).ino, before.ino, "An unchanged patch needs no replacement");
  updateConfig({}, { host: "pi", reset: ["enabled"] });
  assert.deepEqual(read(), {});
});

test("invalid patches, resets and failed callbacks leave bytes, mode and unrelated data untouched", (t) => {
  const { dir, path } = fixture(t, {
    custom: true,
    hosts: { pi: { thinkingLevel: "low" }, claude: { enabled: false } },
  });
  const before = readFileSync(path, "utf8");
  const bad = [
    () => updateConfig({ enabled: "on" }, { host: "pi" }),
    () => updateConfig({ provider: "half" }, { host: "pi" }),
    () => updateConfig({ hosts: {} }),
    () => updateConfig({ custom: false }),
    () => updateConfig({}, { reset: "enabled" }),
    () => updateConfig({}, { reset: ["unknown"] }),
    () => updateConfig({}, { reset: ["model"] }),
    () => updateConfig({ enabled: true }, { reset: ["enabled"] }),
    () =>
      updateConfig(
        () => {
          throw new Error("callback failed");
        },
        { host: "pi" },
      ),
    () => updateConfig(() => ({ thinkingLevel: "off" }), { host: "pi" }),
    () => updateConfig(async () => ({ enabled: true }), { host: "pi" }),
  ];
  for (const run of bad) {
    assert.throws(run);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.equal(statSync(path).mode & 0o777, 0o640);
    assert.deepEqual(readdirSync(dir), ["config.json"]);
  }
});

test("new Pi branches use host defaults; old branch patches and follow still win, and environment disable wins last", (t) => {
  const { path } = fixture(t, {
    enabled: false,
    appendLanguageInstruction: false,
    thinkingLevel: "low",
    provider: "common",
    model: "common-model",
    hosts: {
      pi: { enabled: true, outputEnabled: true, thinkingLevel: "high", provider: "pi", model: "pin" },
      claude: { enabled: false, outputEnabled: false, thinkingLevel: "max" },
    },
  });
  const controls = piControls(),
    fresh = piContext(),
    resumed = piContext([
      { appendLanguageInstruction: true },
      { outputEnabled: false, provider: null, model: null, thinkingLevel: "medium" },
    ]);
  assert.equal(controls.getConfig(fresh).model, "pin");
  assert.equal(controls.getConfig(fresh).thinkingLevel, "high");
  assert.equal(controls.getConfig(fresh).outputEnabled, true);
  assert.equal(controls.getConfig(resumed).model, null);
  assert.equal(controls.getConfig(resumed).thinkingLevel, "medium");
  assert.equal(controls.getConfig(resumed).appendLanguageInstruction, true);
  assert.equal(controls.getConfig(resumed).outputEnabled, false);
  updateConfig({ thinkingLevel: "max", enabled: false }, { host: "pi" });
  assert.equal(controls.getConfig(piContext()).thinkingLevel, "max");
  assert.equal(controls.getConfig(resumed).thinkingLevel, "medium");
  assert.equal(controls.getConfig(resumed).enabled, false, "Fields without a session override continue to inherit");
  process.env.TRANSLATOR_DISABLE = "1";
  assert.equal(controls.getConfig(piContext([{ enabled: true }])).enabled, false);
  assert.equal(controls.getConfig(fresh).outputEnabled, true);
  assert.equal(loadConfig(path, "claude").enabled, false);
});

test("new Claude sessions use Claude defaults, while restored settings and explicit follow override only their session", async (t) => {
  const { path } = fixture(t, {
    enabled: false,
    outputEnabled: false,
    provider: "common",
    model: "pin",
    claudeModel: "common-native",
    thinkingLevel: "low",
    hosts: {
      pi: { enabled: false, thinkingLevel: "max" },
      claude: { enabled: true, outputEnabled: true, claudeModel: "sonnet", thinkingLevel: "high" },
    },
  });
  const config = async (modes) =>
    (await runBridge({ operation: "config", sessionId: "defaults-fixture", modes })).config;
  const before = readFileSync(path, "utf8");
  const fresh = await config();
  assert.equal(fresh.enabled, true);
  assert.equal(fresh.outputEnabled, true);
  assert.equal(fresh.claudeModel, "sonnet");
  assert.equal(fresh.thinkingLevel, "high");
  const modes = {
    enabled: false,
    appendLanguageInstruction: true,
    outputEnabled: false,
    translatorModel: "follow",
    thinkingLevel: "medium",
  };
  const resumed = await config(modes);
  assert.equal(resumed.enabled, false);
  assert.equal(resumed.appendLanguageInstruction, true);
  assert.equal(resumed.outputEnabled, false);
  assert.equal(resumed.claudeModel, null);
  assert.equal(resumed.thinkingLevel, "medium");
  assert.equal(readFileSync(path, "utf8"), before, "Reading new/resumed session defaults writes no configuration");
  updateConfig({ claudeModel: "haiku", thinkingLevel: "max" }, { host: "claude" });
  assert.equal((await config()).claudeModel, "haiku");
  assert.equal((await config(modes)).claudeModel, null);
  assert.equal((await config(modes)).thinkingLevel, "medium");
  process.env.TRANSLATOR_DISABLE = "1";
  assert.equal(inputLocked(), true);
  const locked = await config({ enabled: true });
  assert.equal(locked.enabled, false);
  assert.equal(locked.outputEnabled, true);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).hosts.claude.enabled, true);
});

test("Claude's optional Pi backend inherits only Claude's provider/model pair, independently of Pi", async (t) => {
  fixture(t, {
    provider: "common",
    model: "common-model",
    claudeBackend: "pi",
    hosts: {
      pi: { provider: "pi-host", model: "pi-model" },
      claude: { provider: "claude-host", model: "claude-model" },
    },
  });
  const fresh = (await runBridge({ operation: "config" })).config;
  assert.equal(fresh.provider, "claude-host");
  assert.equal(fresh.model, "claude-model");
  const follow = (await runBridge({ operation: "config", modes: { translatorModel: "follow" } })).config;
  assert.equal(follow.provider, null);
  assert.equal(follow.model, null);
  assert.equal(piControls().getConfig(piContext()).model, "pi-model");
});
