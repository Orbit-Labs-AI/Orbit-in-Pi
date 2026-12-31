import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson, setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { AgyCli, runsEarlierRelease } from "../../src/agy/cli.ts";
import { parsePromptCommand, promptOf } from "../../src/agy/commands.ts";
import { AgyOwnSettings } from "../../src/agy/settings.ts";
import { parseAgyUpdateOutput, updateAgyDaily } from "../../src/agy/updater.ts";
import { MockAgy } from "../support/agy.mjs";

const cliOf = (agy) => new AgyCli({ get: () => agy.binary });

test("the installed release is read once for each executable file, and a failed read is tried again", async (t) => {
  const agy = new MockAgy(t, { version: "1.5.31" });
  const cli = cliOf(agy);
  const before = cli.fingerprint;
  assert.equal((await cli.release()).version, "1.5.31");
  assert.equal((await cli.release()).version, "1.5.31");
  assert.deepEqual(agy.commands, ["--version"]);
  agy.play({ cli: { "--version": { code: 1, stderr: "boom" } } });
  agy.install("another file at the same path, as agy update writes it");
  assert.notEqual(cli.fingerprint, before);
  assert.equal((await cli.release()).version, undefined);
  agy.play({ version: "1.5.32" });
  assert.equal((await cli.release()).version, "1.5.32");
});

test("the settings name the program, else agy's own place, else PATH", (t) => {
  const [home, agy] = [tempDir(t), new MockAgy(t)];
  const cli = new AgyCli({ get: () => "" }, home);
  assert.equal(cli.binary, "agy");
  setEnv(t, { PATH: `/nonexistent:${agy.dir}` });
  assert.equal(cli.absoluteBinary, agy.binary);
  setEnv(t, { PATH: "/nonexistent" });
  assert.match(cli.fingerprint, /#missing$/);
  assert.equal(cli.absoluteBinary, join(home, ".local", "bin", "agy"));
});

test("releases are compared by number, not as text", () => {
  const earlier = [
    ["1.5.31", "1.5.32"],
    ["1.5.9", "1.5.10"],
  ];
  const not = [
    ["1.5.32", "1.5.32"],
    ["1.6.0", "1.5.32"],
    [undefined, "1.5.32"],
    ["1.5.31", undefined],
  ];
  for (const [running, installed] of earlier) assert.equal(runsEarlierRelease(running, installed), true);
  for (const [running, installed] of not) assert.equal(runsEarlierRelease(running, installed), false);
});

test("agy update's answers are read as agy prints them", () => {
  const read = (said, before) =>
    parseAgyUpdateOutput(`⟳ Checking for updates... (current version ${before})\n${said}\n`, before);
  assert.deepEqual(read("✓ You are already on the latest version.", "1.5.32"), { updated: false });
  assert.deepEqual(read("✓ Updated to 1.5.32.", "1.5.31"), { updated: true, to: "1.5.32" });
  assert.deepEqual(read("nothing to say", "1.5.31"), { updated: false });
});

/** An agy whose `update` does what the test says. */
function updatable(version, update) {
  const asked = [];
  const cli = {
    asked,
    release: async () => ({ binary: "agy", version }),
    run: async ([command]) => {
      asked.push(command);
      const { installs, ...result } = update();
      version = installs ?? version;
      return { code: 0, stdout: "", stderr: "", ...result };
    },
  };
  return cli;
}

test("agy's own updater runs at most once a day, never offline, and tells the release it moved to", async (t) => {
  setEnv(t, { PI_OFFLINE: undefined });
  const [file, clock] = [join(tempDir(t), "agy-update.json"), { now: Date.parse("2026-12-17T10:00:00Z") }];
  const run = (cli) => updateAgyDaily(cli, { file, now: () => clock.now });
  const outdated = updatable("1.5.31", () => ({ stdout: "✓ Updated to 1.5.32\n", installs: "1.5.32" }));
  const [first, concurrent] = await Promise.all([run(outdated), run(outdated)]);
  assert.deepEqual(first, { updated: true, from: "1.5.31", to: "1.5.32" });
  assert.equal(concurrent, undefined, "a second Pi starting during the check leaves it to the first");
  assert.deepEqual(readJson(file), { checkedAt: "2026-12-17T10:00:00.000Z", from: "1.5.31", to: "1.5.32" });
  clock.now += 23 * 3_600_000;
  assert.equal(await run(outdated), undefined);
  assert.deepEqual(outdated.asked, ["update"]);
  clock.now += 3_600_000;
  const current = updatable("1.5.32", () => ({ stdout: "✓ You are already on the latest version.\n" }));
  assert.deepEqual(await run(current), { updated: false, from: "1.5.32", to: "1.5.32" });
  clock.now += 48 * 3_600_000;
  setEnv(t, { PI_OFFLINE: "1" });
  assert.equal(await run(current), undefined);
});

test("a damaged note of the last check does not end the updates", async (t) => {
  setEnv(t, { PI_OFFLINE: undefined });
  const file = join(tempDir(t), "agy-update.json");
  writeFileSync(file, '{ "checkedAt": "2026-');
  const cli = updatable("1.5.31", () => ({ stdout: "✓ Updated to 1.5.32\n", installs: "1.5.32" }));
  assert.equal((await updateAgyDaily(cli, { file })).updated, true);
  assert.equal(await updateAgyDaily(cli, { file }), undefined, "the new note counts");
});

test("finishing an update never replaces a newer check another Pi recorded", async (t) => {
  setEnv(t, { PI_OFFLINE: undefined });
  const file = join(tempDir(t), "agy-update.json");
  const now = Date.now();
  const newer = { checkedAt: new Date(now + 24 * 3_600_000).toISOString() };
  const cli = updatable("1.5.31", () => {
    writeFileSync(file, JSON.stringify(newer));
    return { stdout: "Already on the latest version." };
  });
  await updateAgyDaily(cli, { file, now: () => now });
  assert.deepEqual(readJson(file), newer);
});

test("a failed update is reported with agy's last words, and tried again the next day", async (t) => {
  setEnv(t, { PI_OFFLINE: undefined });
  const [file, clock] = [join(tempDir(t), "agy-update.json"), { now: Date.now() }];
  const cli = updatable("1.5.31", () => ({ code: 1, stderr: "checking\nnetwork unreachable\n" }));
  const result = await updateAgyDaily(cli, { file, now: () => clock.now });
  assert.equal(result.updated, false);
  assert.match(result.error, /network unreachable/);
  clock.now += 24 * 3_600_000;
  await updateAgyDaily(cli, { file, now: () => clock.now });
  assert.equal(cli.asked.length, 2);
});

test("a prompt that opens with one of AGY's commands is that command, also stacked under /plan", () => {
  assert.deepEqual(parsePromptCommand("  /Swarm audit the auth flows"), {
    command: "/swarm",
    args: "audit the auth flows",
  });
  const stacked = parsePromptCommand("/plan /boost build\nit");
  assert.deepEqual(stacked, { command: "/boost", args: "build\nit", planned: true });
  assert.equal(promptOf(stacked), "/boost build\nit");
  assert.deepEqual(parsePromptCommand("/plan the work"), { command: "/plan", args: "the work" });
  for (const text of [
    "swarm it",
    "/swarmy",
    "say /swarm",
    "/help",
    "/etc is a folder",
    "/usr/bin/swarm x",
    "/agy status",
    "",
  ])
    assert.equal(parsePromptCommand(text), undefined, text);
});

test("behind /agy run any name is a command, written as AGY writes it", () => {
  const read = (text) => promptOf(parsePromptCommand(text));
  assert.equal(read("/agy run Upper_Case.skill two\nlines"), "/Upper_Case.skill two\nlines");
  assert.equal(read("/agy run /probe-skill"), "/probe-skill");
  assert.equal(read("/agy run Goal review"), "/Goal review");
  assert.deepEqual(parsePromptCommand("/agy run plan /Boost it"), { command: "/boost", args: "it", planned: true });
  assert.equal(parsePromptCommand("/agy run"), undefined);
});

test("the Orchestrator's models are changed in AGY's settings, and nothing else there", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "settings.json");
  writeFileSync(file, JSON.stringify({ colorScheme: "tokyo night", toolPermission: "always-proceed" }));
  const own = new AgyOwnSettings(dir);
  assert.deepEqual([own.alwaysProceeds, own.hasOrchestrator, own.role("planner")], [true, false, undefined]);
  assert.ok(own.permissionWarning?.includes(file), own.permissionWarning);
  assert.deepEqual(own.setRole("planner", "gemini-4-neon", "xhigh"), { model: "gemini-4-neon", effort: "xhigh" });
  assert.deepEqual(own.setRole("executor", "gemini-4-hydrogen", "high"), {
    model: "gemini-4-hydrogen",
    effort: "high",
  });
  assert.deepEqual(readJson(file), {
    colorScheme: "tokyo night",
    toolPermission: "always-proceed",
    orchestrator: { planner: "gemini-4-neon-xhigh", executor: "gemini-4-hydrogen-high" },
  });
  assert.equal(own.setRole("executor", "gemini-4-hydrogen").effort, "high", "the same model keeps its effort");
  assert.equal(own.setRole("planner", "claude-opus-5-5").effort, undefined, "another one starts without");
});

test("a settings file of AGY's that does not parse is never written over", (t) => {
  const dir = tempDir(t);
  const text = '{ "colorScheme": "x", // mine\n}';
  writeFileSync(join(dir, "settings.json"), text);
  assert.throws(() => new AgyOwnSettings(dir).setRole("planner", "gemini-4-neon"), /left as it is/);
  assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), text);
  assert.equal(new AgyOwnSettings(dir).alwaysProceeds, false);
});
