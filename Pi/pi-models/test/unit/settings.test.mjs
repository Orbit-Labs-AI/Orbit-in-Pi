import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { AccountBook } from "../../src/accounts/account-book.ts";
import { takeOverAccounts } from "../../src/accounts/takeover.ts";
import { matchesSlot, parseSlotPatterns } from "../../src/host/slot-patterns.ts";
import { openSettings } from "../../src/settings.ts";
import { CHANNELS, STANDALONE } from "../support/accounts.mjs";

const [CLAUDE] = CHANNELS;
const GEMINI = CHANNELS.find(({ id }) => id === "google-api-1");
const DEEPSEEK = { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "Team" };
const group = (...channels) => ({ channels, labels: {} });

/** The settings and accounts one Pi reads from an agent folder. */
function open(agentDir) {
  const settings = openSettings(agentDir);
  return { settings, book: new AccountBook(settings), file: settings.file };
}

function setup(t, files = {}) {
  const agentDir = writeFiles(tempDir(t), files);
  return { agentDir, ...open(agentDir) };
}

const ids = ({ accounts }) => accounts.channels.map(({ id }) => id);

test("slot names are a list with * for any text; one that names nothing keeps the default and says so", (t) => {
  assert.deepEqual(parseSlotPatterns("google-api-*, gemini-*  google-api-* bad/slot"), ["google-api-*", "gemini-*"]);
  for (const [pattern, id, expected] of [
    ["google-api-*", "google-api-1", true],
    ["google-api-*", "google", false],
    ["google-api-*", "xgoogle-api-1", false],
    ["*-api-*", "google-api-2", true],
    ["a*b*c", "axxbyyc", true],
    ["a*b*c", "abc", true],
    ["a*b*c", "ac", false],
    ["a*a", "a", false],
    ["google", "google", true],
    ["google", "google-api-1", false],
  ])
    assert.equal(matchesSlot(pattern, id), expected, `${pattern} ~ ${id}`);
  const { settings, file } = setup(t, {
    "pi-models/config.json": { schema: 1, decisions: { enabled: "yes", slots: "bad/slot", timeoutSec: 45 } },
  });
  assert.equal(settings.get("decisions.enabled"), true);
  assert.equal(settings.get("decisions.slots"), "google, google-api-*");
  assert.equal(settings.get("decisions.timeoutSec"), 45);
  assert.equal(settings.warnings.length, 2);
  assert.ok(settings.warnings.every((line) => line.startsWith("Ignored invalid decisions.") && line.includes(file)));
});

test("accounts lie next to accounts.enabled in config.json, which nothing writes until there is one", (t) => {
  const { settings, book, file } = setup(t);
  assert.equal(book.add(group()), false);
  assert.equal(existsSync(file), false);
  settings.set("accounts.enabled", false);
  assert.equal(book.add(group(CLAUDE)), true);
  assert.deepEqual(readJson(file), { schema: 1, accounts: { enabled: false, channels: [CLAUDE], labels: {} } });
});

test("two processes keep each other's accounts, settings and renames", (t) => {
  const { agentDir, book, settings, file } = setup(t);
  const other = open(agentDir);
  other.settings.set("decisions.timeoutSec", 45);
  other.book.add(group({ ...CLAUDE, account: "Renamed" }));
  settings.set("decisions.enabled", false);
  book.add(group(CLAUDE, GEMINI));
  const saved = readJson(file);
  assert.deepEqual(saved.decisions, { timeoutSec: 45, enabled: false });
  assert.deepEqual(saved.accounts.channels, [{ ...CLAUDE, account: "Renamed" }, GEMINI]);
});

for (const [what, content] of [
  ["a typo", '{ "accounts": { "channels": [ },, }'],
  ["no settings object", "[]"],
  ["a newer release's format", '{"schema":2,"accounts":{"channels":[]}}'],
]) {
  test(`a config.json with ${what} stays as it is; a new account and the settings hold for the session`, (t) => {
    const { settings, book, file } = setup(t, {
      "pi-models/config.json": { schema: 1, decisions: { timeoutSec: 45 }, accounts: { channels: [CLAUDE] } },
    });
    writeFileSync(file, content);
    assert.throws(() => book.add(group(DEEPSEEK)), /config\.json was left as it is because/);
    assert.deepEqual(ids(book), [CLAUDE.id, DEEPSEEK.id]);
    assert.equal(settings.get("decisions.timeoutSec"), 45);
    assert.equal(readFileSync(file, "utf8"), content);
  });
}

test(
  "an account that cannot be saved because the folder is read-only works for the session, too",
  { skip: process.getuid?.() === 0 && "root writes read-only folders" },
  (t) => {
    const { book, file } = setup(t, { "pi-models/config.json": { schema: 1, accounts: { channels: [CLAUDE] } } });
    chmodSync(dirname(file), 0o555);
    try {
      assert.throws(() => book.add(group(DEEPSEEK)), /EACCES|EPERM/);
    } finally {
      chmodSync(dirname(file), 0o755);
    }
    assert.deepEqual(ids(book), [CLAUDE.id, DEEPSEEK.id]);
  },
);

test("Pi Metrics' accounts move here once, ours win, and its other settings stay there", (t) => {
  const labels = { "minimax-cn": "MiniMax API (CN)" };
  const { agentDir, settings, book } = setup(t, {
    "pi-metrics/config.json": {
      schema: 1,
      footer: { enabled: false },
      accounts: { enabled: false, channels: [CLAUDE, GEMINI], labels },
    },
    "pi-models/config.json": { schema: 1, accounts: { channels: [{ ...CLAUDE, account: "Mine" }] } },
  });
  const [note, ...more] = takeOverAccounts(agentDir, book, settings);
  assert.match(note, /^Moved 2 account channels and 1 \/login name from Pi Metrics settings to Pi Models/);
  assert.deepEqual(more, []);
  assert.deepEqual(book.accounts, { channels: [{ ...CLAUDE, account: "Mine" }, GEMINI], labels });
  assert.equal(settings.get("accounts.enabled"), true, "accounts that were here before stay on");
  assert.deepEqual(readJson(join(agentDir, "pi-metrics/config.json")), {
    schema: 1,
    footer: { enabled: false },
    accounts: { enabled: false },
  });
  assert.deepEqual(takeOverAccounts(agentDir, book, settings), [], "nothing is left to move");
});

test("accounts Pi Metrics had switched off stay off", (t) => {
  const { agentDir, settings, book } = setup(t, {
    "pi-metrics/config.json": { accounts: { enabled: false, channels: [CLAUDE] } },
  });
  assert.match(takeOverAccounts(agentDir, book, settings)[0], /They stay off/);
  assert.deepEqual([settings.get("accounts.enabled"), ids(book)], [false, [CLAUDE.id]]);
  assert.deepEqual(readJson(join(agentDir, "pi-metrics/config.json")), { accounts: { enabled: false } });
});

test("accounts leave Pi Metrics only once they are saved here, and a file it cannot read stays as it is", (t) => {
  const accounts = { channels: [CLAUDE], labels: {} };
  const { agentDir, settings, book } = setup(t, {
    "pi-metrics/config.json": { accounts },
    "pi-models/config.json": "{ typo",
  });
  assert.match(
    takeOverAccounts(agentDir, book, settings)[0],
    /^Could not take over .*pi-metrics.*pi-models.*was left as it is/,
  );
  assert.deepEqual(readJson(join(agentDir, "pi-metrics/config.json")), { accounts });
  assert.deepEqual(ids(book), [CLAUDE.id], "they work in this session");
  const broken = setup(t, { "pi-metrics/config.json": "{ not json" });
  assert.deepEqual(takeOverAccounts(broken.agentDir, broken.book, broken.settings), []);
  assert.equal(readFileSync(join(broken.agentDir, "pi-metrics/config.json"), "utf8"), "{ not json");
});

test("the accounts of a standalone model-accounts.ts are copied once, and the file stays", (t) => {
  const { agentDir, settings, book } = setup(t, { "extensions/model-accounts.ts": STANDALONE });
  assert.match(takeOverAccounts(agentDir, book, settings)[0], /^Copied 2 account channels from .*model-accounts\.ts/);
  assert.deepEqual(ids(book), ["anthropic-sub-1", "google-api-2"]);
  assert.deepEqual(takeOverAccounts(agentDir, book, settings), []);
  assert.ok(existsSync(join(agentDir, "extensions/model-accounts.ts")));
});

test("a failed takeover cannot lose the only persisted copy on retry", (t) => {
  const accounts = { channels: [CLAUDE] };
  const { agentDir, settings, book } = setup(t, {
    "pi-metrics/config.json": { accounts },
    "pi-models/config.json": "{ typo",
  });
  takeOverAccounts(agentDir, book, settings);
  takeOverAccounts(agentDir, book, settings);
  assert.deepEqual(readJson(join(agentDir, "pi-metrics/config.json")).accounts, accounts);
});
test("adding a channel keeps unrecognized fields, skipped entries and their warnings", (t) => {
  const entries = [{ ...CLAUDE, extra: 1 }, { id: "broken" }];
  const { book, file } = setup(t, { "pi-models/config.json": { accounts: { channels: entries } } });
  book.add(group(DEEPSEEK));
  assert.deepEqual(readJson(file).accounts.channels, [...entries, DEEPSEEK]);
  assert.match(book.warnings.join(), /broken/);
});

test("a stale destination cannot convince takeover to discard the only remaining copy", (t) => {
  const accounts = { channels: [CLAUDE] };
  const { agentDir, settings, book, file } = setup(t, {
    "pi-metrics/config.json": { accounts },
    "pi-models/config.json": { accounts },
  });
  writeFileSync(file, "{}");
  takeOverAccounts(agentDir, book, settings);
  const moved = readJson(file).accounts ?? readJson(join(agentDir, "pi-metrics/config.json")).accounts;
  assert.deepEqual(moved?.channels, [CLAUDE]);
});

test("a mixed legacy section cannot silently discard unrecognized channels", (t) => {
  const section = { channels: [CLAUDE, { id: "not-a-channel" }] };
  const { agentDir, settings, book } = setup(t, { "pi-metrics/config.json": { accounts: section } });
  const notes = takeOverAccounts(agentDir, book, settings);
  assert.deepEqual(readJson(join(agentDir, "pi-metrics/config.json")).accounts, section);
  assert.match(notes.join(), /not-a-channel/);
});

test("a future Pi Metrics schema is not treated as a legacy migration", (t) => {
  const legacy = { schema: 2, accounts: { channels: [CLAUDE] } };
  const { agentDir, settings, book } = setup(t, { "pi-metrics/config.json": legacy });
  assert.deepEqual(takeOverAccounts(agentDir, book, settings), []);
  assert.deepEqual(readJson(join(agentDir, "pi-metrics/config.json")), legacy);
  assert.equal(existsSync(settings.file), false);
});

test("an invalid accounts container cannot be replaced by a newly discovered channel", (t) => {
  for (const accounts of ["damaged", { channels: "damaged" }, { labels: ["damaged"] }]) {
    const { book, file } = setup(t, { "pi-models/config.json": { accounts } });
    assert.throws(() => book.add(group(DEEPSEEK)), /accounts/);
    assert.deepEqual(readJson(file), { accounts });
    assert.deepEqual(ids(book), [DEEPSEEK.id]);
  }
});
