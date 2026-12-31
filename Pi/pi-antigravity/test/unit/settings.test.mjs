import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { AgySettings } from "../../src/settings.ts";

const FILE = "pi-antigravity/config.json";

function settings(t, content) {
  const dir = tempDir(t);
  if (content) writeFiles(dir, { [FILE]: content });
  return { store: new AgySettings(dir), stored: () => readJson(join(dir, FILE)), dir };
}

test("without a file every setting has its default", (t) => {
  const { store } = settings(t);
  assert.deepEqual(Object.fromEntries(store.keys.map((key) => [key, store.get(key)])), {
    "acp.profile": "auto",
    "acp.mode": "accept-edits",
    "acp.sessionTimeoutMs": 20_000,
    "acp.turnTimeoutMin": 20,
    "acp.inactivityTimeoutMin": 5,
    "acp.strictFallback": false,
    "model.default": "gemini-4-neon",
    "tools.codemodeOnly": true,
    "steer.mode": "concurrent",
    "rex.swarmPane": true,
    "commands.native": false,
    "agy.binary": "",
    "agy.update": true,
    "quota.track": true,
    "update.check": false,
  });
});

test("loading a flat file migrates the settings accepted by early releases and keeps unrelated data", (t) => {
  const accounts = { list: [{ id: "antigravity-1", extra: true }, "future"] };
  const { store, stored } = settings(t, {
    accounts,
    extra: "kept",
    profile: "STRICT",
    mode: "plan",
    defaultModel: "gemini-4-carbon",
    strictCodemode: "off",
    steerMode: "interrupt",
    autoOpenSwarmPane: 0,
    nativeCommands: 1,
    agyBinary: "/opt/agy",
    sessionTimeoutMs: "30000",
    turnTimeoutMin: 0,
    inactivityTimeoutMin: 15,
    strictFallback: true,
    agyUpdate: false,
    quotaTrack: false,
    updateCheck: true,
  });
  assert.deepEqual(
    store.keys.map((key) => store.get(key)),
    [
      "strict",
      "plan",
      30_000,
      0,
      15,
      true,
      "gemini-4-carbon",
      false,
      "interrupt",
      false,
      true,
      "/opt/agy",
      false,
      false,
      true,
    ],
  );
  assert.deepEqual(store.warnings, []);
  assert.deepEqual(stored(), {
    schema: 1,
    accounts,
    extra: "kept",
    acp: {
      profile: "strict",
      mode: "plan",
      sessionTimeoutMs: 30_000,
      turnTimeoutMin: 0,
      inactivityTimeoutMin: 15,
      strictFallback: true,
    },
    model: { default: "gemini-4-carbon" },
    tools: { codemodeOnly: false },
    steer: { mode: "interrupt" },
    rex: { swarmPane: false },
    commands: { native: true },
    agy: { binary: "/opt/agy", update: false },
    quota: { track: false },
    update: { check: true },
  });
});

test("migration omits obsolete settings and defaults, not an explicit cap, and never saves environment overrides", (t) => {
  setEnv(t, { PI_ANTIGRAVITY_PROFILE: "native", ORBIT_AGY_TURN_TIMEOUT_MIN: "15" });
  const { store, stored } = settings(t, {
    profile: " strict ",
    mode: "accept-edits",
    defaultModel: "gemini-4-neon",
    defaultThinking: "xhigh",
    autoOpenSwarmPane: true,
    strictCodemode: "on",
    sessionTimeoutMs: 20_000,
    turnTimeoutMin: 20,
    inactivityTimeoutMin: 0,
  });
  store.load();
  assert.deepEqual([store.get("acp.profile"), store.get("acp.turnTimeoutMin")], ["orchestration", 15]);
  assert.deepEqual(stored(), { schema: 1, acp: { profile: "strict", turnTimeoutMin: 20, inactivityTimeoutMin: 0 } });
});

test("an account edit migrates the latest flat file under the same lock and leaves a future schema alone", (t) => {
  const { store, stored, dir } = settings(t);
  store.load();
  writeFiles(dir, { [FILE]: { strictCodemode: "no", acp: { unrelated: true }, profile: "NATIVE" } });
  const accounts = { list: [{ id: "antigravity-1" }] };
  store.writeSection("accounts", accounts);
  assert.deepEqual(stored(), {
    schema: 1,
    acp: { unrelated: true, profile: "orchestration" },
    tools: { codemodeOnly: false },
    accounts,
  });
  const future = { schema: 99, profile: "STRICT" };
  writeFiles(dir, { [FILE]: future });
  assert.equal(store.load().get("acp.profile"), "auto");
  assert.throws(() => store.set("acp.profile", "strict"), /newer/);
  assert.deepEqual(stored(), future);
});

test("a variable beats the file, in its present and its early name, and is never written", (t) => {
  setEnv(t, {
    PI_ANTIGRAVITY_PROFILE: "native",
    ORBIT_AGY_STEER_MODE: "interrupt",
    PI_ANTIGRAVITY_STEER_MODE: undefined,
  });
  const { store, stored } = settings(t, { schema: 1, acp: { profile: "strict" } });
  assert.deepEqual([store.get("acp.profile"), store.get("steer.mode")], ["orchestration", "interrupt"]);
  store.set("rex.swarmPane", false);
  assert.deepEqual(stored(), { schema: 1, acp: { profile: "strict" }, rex: { swarmPane: false } });
});

test("a value that cannot be used is named, and its default applies", (t) => {
  const { store } = settings(t, { schema: 1, steer: { mode: "sideways" }, acp: { sessionTimeoutMs: 5 } });
  assert.deepEqual([store.get("steer.mode"), store.get("acp.sessionTimeoutMs")], ["concurrent", 20_000]);
  assert.match(store.warnings.join("\n"), /steer\.mode[^]*acp\.sessionTimeoutMs|acp\.sessionTimeoutMs[^]*steer\.mode/);
});

test("a turn cap that is the default here is kept, for a run without a terminal has another one", (t) => {
  const { store, stored } = settings(t);
  store.set("acp.turnTimeoutMin", 20);
  assert.deepEqual(stored().acp, { turnTimeoutMin: 20 });
  store.set("acp.sessionTimeoutMs", 20_000);
  assert.deepEqual(stored().acp, { turnTimeoutMin: 20 }, "any other default is not written");
});

test("what the user edits in the file, or another Pi changes, applies at the next look", (t) => {
  const { store, dir } = settings(t);
  assert.equal(store.get("steer.mode"), "concurrent");
  new AgySettings(dir).load().set("steer.mode", "interrupt");
  assert.equal(store.get("steer.mode"), "interrupt");
  writeFiles(dir, { [FILE]: { accounts: { list: [{ id: "antigravity-1" }] } } });
  assert.deepEqual(store.section("accounts"), { list: [{ id: "antigravity-1" }] });
  assert.equal(store.get("steer.mode"), "concurrent");
});

test("a file that does not parse is never written over, and the accounts in it stay", (t) => {
  const { store, dir } = settings(t);
  const text = '{ "accounts": { "list": [{ "id": "antigravity-2" }] }, }';
  writeFiles(dir, { [FILE]: text });
  assert.equal(store.get("steer.mode"), "concurrent");
  assert.throws(() => store.set("steer.mode", "interrupt"), /left as it is/);
  assert.throws(() => store.updateSection("accounts", () => undefined), /left as it is/);
  assert.throws(() => readJson(join(dir, FILE)));
});

test("acp.mode accepts always-proceed and its bypass/yolo aliases", (t) => {
  const { store } = settings(t);
  for (const input of ["always-proceed", "bypass", "yolo"]) {
    store.set("acp.mode", input);
    assert.equal(store.get("acp.mode"), "always-proceed");
  }
  setEnv(t, { PI_ANTIGRAVITY_MODE: "bypass" });
  const { store: envStore } = settings(t);
  assert.equal(envStore.get("acp.mode"), "always-proceed");
});
