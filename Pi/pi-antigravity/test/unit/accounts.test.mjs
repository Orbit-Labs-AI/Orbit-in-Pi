import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { Account, accountSessionKey, parseAccountSessionKey } from "../../src/accounts/account.ts";
import { Accounts } from "../../src/accounts/accounts.ts";

/** The accounts over the part of the settings file that lists them. */
function accountsOf(list) {
  let section = list && { list };
  const settings = {
    section: () => section,
    updateSection: (_name, change) => void (section = change(section)),
  };
  return Object.assign(new Accounts(settings, "/agent"), { stored: () => section });
}

test("an entry without a usable id is skipped with a warning, and so is a home that keeps nothing apart", () => {
  const accounts = accountsOf([
    { id: "antigravity-1", label: "Personal" },
    { id: " Antigravity-Work ", label: "" },
    { id: "antigravity-1", label: "twice" },
    { id: "antigravity" },
    { id: "other-2" },
    "text",
    { id: "antigravity-abs", home: "/tmp/custom" },
    { id: "antigravity-rel", home: "relative" },
    { id: "antigravity-system", home: homedir() },
  ]);
  assert.deepEqual(accounts.entries, [
    { id: "antigravity-1", label: "Personal" },
    { id: "antigravity-work", label: "antigravity-work" },
    { id: "antigravity-abs", label: "antigravity-abs", home: "/tmp/custom" },
    { id: "antigravity-rel", label: "antigravity-rel" },
    { id: "antigravity-system", label: "antigravity-system" },
  ]);
  assert.equal(accounts.warnings.length, 6);
  assert.match(accounts.warnings.at(-1), /other than the system home/);
});

test("a new account gets the lowest free number, never one Pi still has a sign-in for", () => {
  assert.equal(accountsOf().nextId(), "antigravity-1");
  assert.equal(accountsOf([{ id: "antigravity-2" }]).nextId(), "antigravity-1");
  assert.equal(accountsOf([{ id: "antigravity-1" }, { id: "antigravity-3" }]).nextId(), "antigravity-2");
  assert.equal(accountsOf([{ id: "antigravity-1" }]).nextId(new Set(["antigravity-2"])), "antigravity-3");
});

test("adding, renaming and removing change one account, and the last one removed leaves no list", () => {
  const accounts = accountsOf([{ id: "antigravity-1", label: "One", home: "/tmp/custom" }]);
  accounts.add({ id: "antigravity-2", label: "Two" });
  accounts.rename(accounts.find("antigravity-1"), "Uno");
  assert.deepEqual(accounts.stored(), {
    list: [
      { id: "antigravity-1", label: "Uno", home: "/tmp/custom" },
      { id: "antigravity-2", label: "Two" },
    ],
  });
  accounts.remove(accounts.find("antigravity-1"));
  accounts.remove(accounts.find("antigravity-2"));
  assert.equal(accounts.stored(), undefined);
});

test("a command means the account of the session's model, else the first; a bare provider is none", () => {
  const accounts = accountsOf([{ id: "antigravity-1" }, { id: "antigravity-2" }]);
  assert.equal(accounts.active("antigravity-2").id, "antigravity-2");
  assert.equal(accounts.active("anthropic").id, "antigravity-1");
  assert.deepEqual(
    ["antigravity", "antigravity-1", "antigravity-9", undefined].map((id) => accounts.has(id)),
    [false, true, false, false],
  );
  assert.equal(accountsOf().active("antigravity"), undefined);
});

test("a home of the user's choice is never one this package may delete", () => {
  const own = new Account({ id: "antigravity-1", label: "One" }, 0, "/agent");
  assert.deepEqual([own.home, own.isManaged, own.name], ["/agent/pi-antigravity/accounts/antigravity-1", true, "One"]);
  const chosen = new Account({ id: "antigravity-1", label: "antigravity-1", home: "/tmp/elsewhere" }, 0, "/agent");
  assert.deepEqual([chosen.home, chosen.isManaged, chosen.name], ["/tmp/elsewhere", false, undefined]);
});

test("a Pi session has a key for each account, and early releases' keys still name theirs", () => {
  assert.equal(accountSessionKey("s1", "antigravity-1"), "s1::antigravity-1");
  assert.equal(accountSessionKey("s1"), "s1");
  assert.deepEqual(parseAccountSessionKey("s1::antigravity-1"), { piSessionId: "s1", accountId: "antigravity-1" });
  assert.deepEqual(parseAccountSessionKey("s1"), { piSessionId: "s1", accountId: "antigravity" });
  assert.deepEqual(parseAccountSessionKey("cwd:/a::b"), { piSessionId: "cwd:/a::b", accountId: "antigravity" });
});

test("agy runs in the account's home, without what leads to another account, and with the user's own tool settings", (t) => {
  const home = tempDir(t);
  writeFiles(home, { ".config/git/config": "[user]\n", ".config/gh/hosts.yml": "", ".npm/x": "", ".npmrc": "" });
  const account = new Account({ id: "antigravity-2", label: "Two" }, 0, join(home, "agent"));
  const base = {
    HOME: home,
    PATH: "/usr/bin",
    npm_config_cache: "/elsewhere/npm-cache",
    AGY_GEMINI_DIR: "/custom/gemini",
    AGY_APP_DATA_DIR: "/custom/data",
    GEMINI_HOME: "/custom",
    DBUS_SESSION_BUS_ADDRESS: "unix:/run/bus",
    REX_BLOCK: "block:1",
    ANTIGRAVITY_SIDECAR_UI_TOKEN: "secret",
  };
  assert.deepEqual(account.environment(base), {
    HOME: account.home,
    PATH: "/usr/bin",
    npm_config_cache: "/elsewhere/npm-cache",
    GIT_CONFIG_GLOBAL: join(home, ".config/git/config"),
    GH_CONFIG_DIR: join(home, ".config/gh"),
    NPM_CONFIG_USERCONFIG: join(home, ".npmrc"),
  });
  assert.equal(account.environmentChanges(base).unset.includes("REX_BLOCK"), false, "a pane keeps its own terminal's");
});

test("an account shares the user's instructions and customizations, never their sign-in, and leaves them when it goes", (t) => {
  const root = tempDir(t);
  const shared = join(root, "user", ".gemini");
  writeFiles(shared, {
    "GEMINI.md": "rules\n",
    "AGENTS.md": "the user's\n",
    "config/config.json": "{}\n",
    "antigravity-unified-session": "",
    "antigravity-cli/antigravity-oauth-token-unified": "token",
  });
  const account = new Account({ id: "antigravity-2", label: "", home: join(root, "account") });
  writeFiles(account.geminiDir, { "AGENTS.md": "its own\n" });
  account.prepare(shared).prepare(shared);
  assert.equal(realpathSync(join(account.geminiDir, "config")), realpathSync(join(shared, "config")));
  assert.equal(readFileSync(join(account.geminiDir, "GEMINI.md"), "utf8"), "rules\n");
  assert.equal(readFileSync(join(account.geminiDir, "AGENTS.md"), "utf8"), "its own\n");
  assert.equal(lstatSync(account.appDataDir).isSymbolicLink(), false);
  assert.equal(account.hasToken, false);
  assert.equal(existsSync(join(account.geminiDir, "antigravity-unified-session")), false);
  rmSync(account.home, { recursive: true });
  assert.equal(readFileSync(join(shared, "config", "config.json"), "utf8"), "{}\n");
});

test("only a fresh macOS account home gets a default keychain preference", (t) => {
  const root = tempDir(t);
  const prepared = (name) => new Account({ id: "antigravity-2", label: "", home: join(root, name) }).prepare(root);
  const preferences = (name) => join(root, name, "Library", "Preferences", "com.apple.security.plist");
  prepared("fresh");
  if (process.platform === "darwin" && process.getuid?.() !== 0) {
    const plist = readFileSync(preferences("fresh"), "utf8");
    assert.match(plist, /<key>DefaultKeychain<\/key>\s*<array>\s*<dict>/);
    assert.match(plist, /<key>DbName<\/key>\s*<string>\/Library\/Keychains\/System\.keychain<\/string>/);
  } else assert.equal(existsSync(preferences("fresh")), false);

  writeFiles(root, {
    "own/Library/Keychains/x": "",
    "chosen/Library/Preferences/com.apple.security.plist": "chosen",
  });
  prepared("own");
  assert.equal(existsSync(preferences("own")), false, "a home with keychains of its own keeps them");
  prepared("chosen");
  assert.equal(readFileSync(preferences("chosen"), "utf8"), "chosen");
});
