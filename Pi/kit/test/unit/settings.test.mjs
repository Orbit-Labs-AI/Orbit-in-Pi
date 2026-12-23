import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readlinkSync, symlinkSync, utimesSync, existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { absolutePath, choice, count, shortcut, Text, text, toggle } from "../../src/settings/setting.ts";
import { SettingsStore } from "../../src/settings/store.ts";

const about = { group: "Sample", label: "Label", description: "What it does." };
const schema = {
  "footer.enabled": toggle(true, { ...about, formerly: ["enabled"] }),
  "pane.side": choice("right", ["right", "left"], { ...about, env: ["PI_SAMPLE_SIDE", "OLD_SIDE"] }, { l: "left" }),
  "pane.ratio": count(42, { min: 20, max: 70, steps: [30, 42] }, about),
  "keys.open": shortcut({ mac: "ctrl+shift+o", other: "ctrl+alt+o" }, about),
  "render.browser": absolutePath(about),
};
const identity = { product: "Pi Sample", dataDir: "pi-sample" };

function store(t, stored, options = {}) {
  const agentDir = options.agentDir ?? tempDir(t);
  if (stored !== undefined) writeFiles(agentDir, { "pi-sample/config.json": stored });
  return new SettingsStore(schema, { agentDir, identity, env: {}, ...options }).load();
}

test("each kind of setting takes what a person types and refuses the rest", () => {
  const parse = (setting, ...inputs) => inputs.map((input) => setting.parse(input));
  assert.deepEqual(parse(schema["footer.enabled"], "on", "Yes", "0", "maybe"), [true, true, false, undefined]);
  assert.deepEqual(parse(schema["pane.side"], "LEFT", "l", "top"), ["left", "left", undefined]);
  assert.deepEqual(parse(schema["pane.ratio"], "70", "71", "4.5", "-1"), [70, undefined, undefined, undefined]);
  assert.deepEqual(parse(schema["keys.open"], "Ctrl+Shift+U", "none", "u"), ["ctrl+shift+u", "", undefined]);
  assert.deepEqual(parse(schema["render.browser"], "/opt/chrome", "default", "chrome", "/a\u0007"), [
    "/opt/chrome",
    "",
    undefined,
    undefined,
  ]);
  assert.equal(text("", about).parse("a, b"), "a, b");
  assert.equal(schema["keys.open"].text.reload, true, "shortcuts are read when Pi loads the extension");
});

test("only values that differ from the defaults are stored, nested by group", (t) => {
  const settings = store(t);
  settings.set("pane.side", "left");
  settings.set("footer.enabled", true);
  assert.deepEqual(readJson(settings.file), { pane: { side: "left" }, schema: 1 });
  assert.deepEqual(
    [settings.get("pane.side"), settings.source("pane.side"), settings.isDefault("pane.ratio")],
    ["left", "file", true],
  );
  settings.set("pane.side", "right");
  assert.deepEqual(readJson(settings.file), { schema: 1 }, "back at the default, nothing is kept");
  assert.throws(() => settings.set("pane.ratio", 99), /pane\.ratio takes a whole number from 20 to 70/);
});

test("a change starts from the file as another Pi left it, and keeps what this release does not know", (t) => {
  const settings = store(t, { schema: 1, pane: { side: "left", newer: 1 }, accounts: { list: ["a"] } });
  writeFiles(join(settings.file, "..", ".."), {
    "pi-sample/config.json": { schema: 1, pane: { side: "left", ratio: 30, newer: 1 }, accounts: { list: ["a", "b"] } },
  });
  settings.set("footer.enabled", false);
  assert.deepEqual(readJson(settings.file), {
    schema: 1,
    pane: { side: "left", ratio: 30, newer: 1 },
    accounts: { list: ["a", "b"] },
    footer: { enabled: false },
  });
  settings.reset();
  assert.deepEqual(
    readJson(settings.file),
    { schema: 1, pane: { newer: 1 }, accounts: { list: ["a", "b"] } },
    "a reset takes only settings",
  );
  settings.writeSection("accounts", undefined);
  assert.equal(settings.section("accounts"), undefined);
});

test("a file with a typo or from a newer release is never written over", (t) => {
  for (const [stored, reason] of [
    ["{ schema: ", /not valid JSON/],
    ["[]", /not a JSON object/],
    [{ schema: 2 }, /a newer Pi Sample wrote it/],
  ]) {
    const settings = store(t, stored);
    assert.match(settings.warnings[0], reason);
    assert.equal(settings.get("pane.side"), "right", "the defaults apply meanwhile");
    assert.throws(() => settings.set("pane.side", "left"), /was left as it is/);
  }
});

test("an invalid value falls back to its default with a warning, and an earlier key still counts until the next change", (t) => {
  const settings = store(t, { enabled: false, pane: { ratio: "wide" } });
  assert.deepEqual([settings.get("footer.enabled"), settings.get("pane.ratio")], [false, 42]);
  assert.match(settings.warnings.join(), /Ignored invalid pane\.ratio/);
  settings.set("footer.enabled", false);
  assert.deepEqual(readJson(settings.file), { pane: { ratio: "wide" }, footer: { enabled: false }, schema: 1 });
});

test("a variable fills in for the file, or beats it, as the package decides", (t) => {
  const env = { OLD_SIDE: "left", PI_SAMPLE_SIDE: "nowhere" };
  const fallback = store(t, { pane: {} }, { env });
  assert.deepEqual([fallback.get("pane.side"), fallback.source("pane.side")], ["left", "environment"]);
  fallback.set("pane.side", "right");
  assert.deepEqual(
    [fallback.get("pane.side"), fallback.source("pane.side")],
    ["right", "file"],
    "a chosen default is stored against the variable",
  );
  const override = store(t, { pane: { side: "right" } }, { env, environment: "override" });
  assert.equal(override.get("pane.side"), "left");
});

test("whoever subscribed hears of a change, and nothing is written after an uninstall", (t) => {
  const settings = store(t);
  const heard = [];
  const stop = settings.subscribe((keys) => heard.push(...keys));
  settings.set("pane.ratio", 30);
  settings.reset("pane.ratio");
  stop();
  settings.set("pane.ratio", 30);
  assert.deepEqual(heard, ["pane.ratio", "pane.ratio"]);
  settings.freeze();
  assert.throws(() => settings.reset(), /was uninstalled; reload Pi/);
});

test("a config that is a link into a dotfiles repository stays a link", (t) => {
  const agentDir = tempDir(t);
  writeFiles(agentDir, { "dotfiles/config.json": { schema: 1 }, "pi-sample/other": "" });
  const link = join(agentDir, "pi-sample", "config.json");
  symlinkSync(join(agentDir, "dotfiles", "config.json"), link);
  store(t, undefined, { agentDir }).set("pane.side", "left");
  assert.equal(readlinkSync(link), join(agentDir, "dotfiles", "config.json"));
  assert.equal(readJson(link).pane.side, "left");
});

test("section edits see the last account change and keep schema settings even on replacement or deletion", (t) => {
  const agentDir = tempDir(t);
  const a = store(t, { footer: { enabled: false, channels: [1] } }, { agentDir });
  const b = store(t, undefined, { agentDir });
  b.writeSection("footer", { channels: [1, 2], enabled: true });
  assert.equal(b.get("footer.enabled"), false);
  a.updateSection("footer", ({ channels }) => ({ channels: [...channels, 3] }));
  assert.deepEqual(readJson(a.file).footer, { channels: [1, 2, 3], enabled: false });
  a.writeSection("footer", undefined);
  assert.deepEqual(readJson(a.file).footer, { enabled: false });
  assert.throws(
    () =>
      a.updateSection("footer", () => {
        throw new Error("refused");
      }),
    /refused/,
  );
  assert.deepEqual(readJson(a.file).footer, { enabled: false });
});

test("a typo refuses a change without moving the running session to defaults", (t) => {
  const agentDir = tempDir(t);
  const s = store(t, { footer: { enabled: false }, accounts: { channels: [1] } }, { agentDir });
  writeFiles(agentDir, { "pi-sample/config.json": "{" });
  for (const run of [() => s.set("pane.side", "left"), () => s.reset(), () => s.writeSection("accounts", {})]) {
    assert.throws(run, /not valid JSON/);
    assert.equal(s.get("footer.enabled"), false);
    assert.deepEqual(s.section("accounts"), { channels: [1] });
    assert.equal(readFileSync(s.file, "utf8"), "{");
  }
});
for (const [reason, value] of [
  ["string schema", { schema: "5" }],
  ["fractional schema", { schema: 0.5 }],
  ["oversized file", { x: "x".repeat(256 * 1024) }],
]) {
  test("a " + reason + " cannot be rewritten", (t) => {
    const s = store(t, value, { revision: 4 });
    const bytes = readFileSync(s.file);
    assert.throws(() => s.reset(), /was left as it is/);
    assert.equal(readFileSync(s.file).equals(bytes), true);
  });
}

test("abandoned tickets can be reclaimed but a nonregular config is never replaced", (t) => {
  const s = store(t, { schema: 1 });
  const ticket = join(s.file + ".orbit-lock", process.pid + "-1234567890abcdef");
  mkdirSync(ticket, { recursive: true });
  utimesSync(ticket, new Date(0), new Date(0));
  s.set("pane.side", "left");
  assert.equal(existsSync(ticket), false);
  assert.equal(readJson(s.file).pane.side, "left");
  const dir = store(t);
  mkdirSync(dir.file, { recursive: true });
  assert.throws(() => dir.reset(), /regular file/);
});

test("an explicit zero default from the TUI also disables the timeout headlessly", (t) => {
  const agentDir = tempDir(t);
  const timeout = (fallback) =>
    new SettingsStore(
      { "acp.turnTimeoutMin": count(fallback, { min: 0, max: 60 }, { ...about, keepDefault: true }) },
      { agentDir, identity },
    ).load();
  timeout(0).set("acp.turnTimeoutMin", 0);
  assert.equal(timeout(20).get("acp.turnTimeoutMin"), 0);
  timeout(0).reset();
  assert.equal(timeout(20).get("acp.turnTimeoutMin"), 20);
});

test("legacy codecs run once under the same edit as the revision change", (t) => {
  const agentDir = writeFiles(tempDir(t), {
    "pi-sample/config.json": { strictCodemode: "off", profile: "STRICT", sessionTimeoutMs: "30000", other: 1 },
  });
  const schema = {
    "tools.codemodeOnly": toggle(true, about),
    "tools.profile": choice("auto", ["auto", "strict"], about),
    "tools.timeout": count(20000, { min: 0, max: 60000 }, about),
  };
  const seen = [];
  const s = new SettingsStore(schema, {
    agentDir,
    identity,
    revision: 3,
    migrate(record, from) {
      seen.push(from);
      record.tools = {
        codemodeOnly: schema["tools.codemodeOnly"].parse(record.strictCodemode),
        profile: schema["tools.profile"].parse(record.profile),
        timeout: schema["tools.timeout"].parse(record.sessionTimeoutMs),
      };
      delete record.strictCodemode;
      delete record.profile;
      delete record.sessionTimeoutMs;
    },
  }).load();
  assert.deepEqual(
    [s.get("tools.codemodeOnly"), s.get("tools.profile"), s.get("tools.timeout")],
    [false, "strict", 30000],
  );
  assert.deepEqual(readJson(s.file), {
    schema: 3,
    other: 1,
    tools: { codemodeOnly: false, profile: "strict", timeout: 30000 },
  });
  s.load();
  assert.deepEqual(seen, [0]);
  writeFiles(agentDir, {
    "pi-sample/config.json": { strictCodemode: "on", profile: "STRICT", sessionTimeoutMs: "30000" },
  });
  s.set("tools.profile", "auto");
  assert.equal(readJson(s.file).tools.timeout, 30000);
  assert.deepEqual(seen, [0, 0]);
});

test("text normalization, including an explicit clear, is up to the setting", () => {
  const slots = text("default slot", about, { normalize: (input) => input.trim() || undefined });
  assert.equal(slots.decode(""), undefined);
  assert.equal(slots.parse("none"), undefined);
  assert.equal(text("", about).parse("none"), "");
});

test("a choice cannot resolve an inherited alias", (t) => {
  const s = store(t, { pane: { side: "constructor" } });
  assert.equal(s.get("pane.side"), "right");
  assert.match(s.warnings.join(), /Ignored invalid/);
});

test("mixed or empty setting paths are refused before the store can write", (t) => {
  for (const key of ["flat", ".key", "group.", "__proto__.x"])
    assert.throws(
      () => new SettingsStore({ ...schema, [key]: toggle(true, about) }, { agentDir: tempDir(t), identity }),
      /setting key/,
    );
});

test("a text subclass can restore its required default on clear for both commands and files", () => {
  class Required extends Text {
    decode(input) {
      const parsed = super.decode(input);
      return parsed === "" ? this.fallback : parsed;
    }
  }
  const model = new Required("model", about);
  assert.deepEqual([model.parse("none"), model.decode(""), model.parse("another")], ["model", "model", "another"]);
});

test("an asynchronous section callback cannot silently erase the file while leaving the transaction", (t) => {
  const s = store(t, { accounts: { channels: [1] } });
  const before = readFileSync(s.file, "utf8");
  assert.throws(() => s.updateSection("accounts", async () => ({ channels: [2] })), /synchronous/);
  assert.equal(readFileSync(s.file, "utf8"), before);
});
