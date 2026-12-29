import assert from "node:assert/strict";
import test from "node:test";
import { USAGE } from "../support/agy-usage.mjs";
import { PiWithAgy } from "../support/pi.mjs";

const TWO = ["antigravity-1", "antigravity-2"];
const report = (...buckets) => JSON.stringify({ groups: [{ name: "Gemini Models", buckets }] });

/** What `/agy usage` shows when agy prints this. */
async function usage(t, printed, { command = "/agy usage", ...options } = {}) {
  const pi = await PiWithAgy.start(t, { scenario: { cli: { "usage --json": printed } }, ...options });
  await pi.session.prompt(command);
  return { pi, shown: pi.ui.notices.at(-1) };
}

test("the bars and the percentages of an account line up, whatever its limits are called", async (t) => {
  const today = JSON.parse(USAGE).command.data.groups[0].buckets.find(({ window }) => window === "5h");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(today.reset_time) });
  const seen = new Map();
  const panel = ({ rows }) =>
    [32, 40, 48, 60, 80, 100, 120, 240].forEach((columns) => seen.set(columns, rows(columns)));
  await usage(t, USAGE, { answers: { panel } });
  const lines = seen.get(100);
  assert.match(lines[0], /^─ Antigravity quota ─/);
  const bars = lines.filter((line) => line.includes("█"));
  assert.deepEqual(
    bars.map((line) => line.replace(/ +resets.*/, "")),
    [
      `  [5h] Five Hour Limit Remaining   ${"█".repeat(20)}  99.125%`,
      `  [weekly] Weekly Limit Remaining  ${"█".repeat(20)}  99.625%`,
      `  [5h] Five Hour Limit Remaining   ${"█".repeat(20)}     100%`,
      `  [weekly] Weekly Limit Remaining  ${"█".repeat(20)}     100%`,
    ],
    "the short window first in each group",
  );
  assert.match(bars[0], /resets \d\d:\d\d$/);
  assert.match(bars[1], /resets \d\d:\d\d on [89] Jan$/);
  assert.doesNotMatch(bars[2], /resets/, "AGY names 1970 for a limit nobody has touched yet");
  for (const [columns, rows] of seen) {
    const ends = rows.flatMap((row) => [...row.matchAll(/[\d.]+%/g)].map((found) => found.index + found[0].length));
    assert.deepEqual([ends.length, new Set(ends).size], [4, 1], `whole and flush right at ${columns} columns`);
    assert.ok(rows.every((row) => row.length <= columns));
  }
});

test("a client without Pi's terminal gets the same as text", async (t) => {
  const { shown } = await usage(t, USAGE, { mode: "rpc" });
  assert.equal(shown.level, "info");
  assert.match(
    shown.message,
    /^Antigravity quota:\nantigravity-1\nGemini Models\n\[5h\] Five Hour Limit Remaining +█{20} +99\.125%/,
  );
});

test("a limit without a percentage says what is known of it, and one that is off says that", async (t) => {
  const { shown } = await usage(
    t,
    report(
      { name: "Requests", window: "5h", remaining_amount: 1042 },
      { name: "Images", window: "daily", remaining_fraction: 0.25, remaining_amount: 10 },
      { name: "Audio", window: "weekly" },
      { name: "Video", window: "weekly", disabled: true, remaining_fraction: 1 },
    ),
  );
  const said = shown.message.split("\n").flatMap((row) => (row.includes("[") ? [row.trim().split(/ {2,}/)] : []));
  assert.deepEqual(said, [
    ["[5h] Requests", "1,042 left"],
    ["[weekly] Audio", "quota info unavailable"],
    ["[weekly] Video", "disabled"],
    ["[daily] Images", "█".repeat(5) + "░".repeat(15), "25%", "10 left"],
  ]);
});

test("the quota of every account is asked for at once, each with its own sign-in", async (t) => {
  const { pi, shown } = await usage(t, USAGE, { command: "/agy usage all", accounts: TWO });
  assert.deepEqual(shown.message.match(/antigravity-[12]$/gm), TWO);
  const homes = pi.agy
    .requests()
    .filter(({ method }) => method === "cli")
    .map(({ home }) => home);
  assert.deepEqual(
    homes.sort(),
    TWO.map((id) => pi.accountHome(id)),
  );
});

test("a busy server is asked once more; a missing sign-in is not, and says what to do", async (t) => {
  const busy = await usage(t, { code: 1, stderr: "RESOURCE_EXHAUSTED: HARD_THROTTLE" });
  assert.equal(busy.pi.agy.commands.length, 2);
  assert.match(busy.shown.message, /agy usage failed \(antigravity-1\): RESOURCE_EXHAUSTED/);
  assert.equal(busy.shown.level, "warning");
  await busy.pi.close();
  const out = await usage(t, { code: 1, stderr: "Error: not signed in" });
  assert.equal(out.pi.agy.commands.length, 1);
  assert.match(out.shown.message, /Run \/agy login antigravity-1 to sign in/);
});

test("an account nobody has is named with the ones there are", async (t) => {
  const { pi, shown } = await usage(t, USAGE, { command: "/agy usage antigravity-9" });
  assert.match(shown.message, /Unknown account "antigravity-9". Use: \/agy usage \[all \| antigravity-1\]/);
  assert.deepEqual(pi.agy.commands, []);
});
