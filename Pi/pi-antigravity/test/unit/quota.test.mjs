import assert from "node:assert/strict";
import test from "node:test";
import { formatQuotaPercent, parseAgyUsageJson } from "../../src/agy/quota.ts";
import { quotaObservation, QuotaTracker } from "../../src/metrics/quota.ts";
import { USAGE } from "../support/agy-usage.mjs";

const CATALOG = [
  { id: "gemini-4-neon", displayName: "Gemini 4 Neon" },
  { id: "gemini-4-carbon", displayName: "Gemini 4 Carbon" },
  { id: "gemini-pro-orchestrator-neon", displayName: "Orchestrator (Neon)" },
  { id: "claude-opus-5-5", displayName: "Claude Opus 5.5" },
];

test("a percentage keeps the precision AGY reports", () => {
  const shown = [1, 0.991254, 0.9013, 0.00042, 0].map(formatQuotaPercent);
  assert.deepEqual(shown, ["100%", "99.125%", "90.1%", "0.042%", "0%"]);
});

test("AGY's report is read whichever way it is wrapped, and an answer that is none says so", () => {
  const { data } = JSON.parse(USAGE).command;
  const wrapped = [data, { data }, { event: "result", result: { command: { data } } }, { status: "ok", data }];
  for (const raw of wrapped) assert.equal(parseAgyUsageJson(JSON.stringify(raw)).groups.length, 2);
  const refused = [
    ["no json", /not valid JSON/],
    ["[]", /not a JSON object/],
    [JSON.stringify({ status: "FAILED", data }), /status FAILED/],
    [JSON.stringify({ groups: [] }), /no quota groups/],
  ];
  for (const [raw, reason] of refused) assert.throws(() => parseAgyUsageJson(raw), reason);
});

test("Pi Metrics gets the quota in numbers, with the models each limit is for", () => {
  const observedAt = new Date("2000-01-01T12:00:00Z");
  const target = { sessionId: "pi-1", provider: "antigravity-1", observedAt, catalog: CATALOG };
  assert.deepEqual(quotaObservation(parseAgyUsageJson(USAGE), target), {
    version: 1,
    source: "pi-antigravity",
    sessionId: "pi-1",
    provider: "antigravity-1",
    observedAt: "2000-01-01T12:00:00.000Z",
    groups: [
      {
        name: "Gemini Models",
        models: ["gemini-4-neon", "gemini-4-carbon", "gemini-pro-orchestrator-neon"],
        buckets: [
          {
            id: "gemini-weekly",
            window: "weekly",
            remainingFraction: 0.99625,
            resetAt: "2000-01-08T12:00:00.000Z",
          },
          { id: "gemini-5h", window: "5h", remainingFraction: 0.99125, resetAt: "2000-01-01T15:00:00.000Z" },
        ],
      },
      {
        name: "Claude and GPT models",
        models: ["claude-opus-5-5"],
        buckets: [
          { id: "3p-weekly", window: "weekly", remainingFraction: 1, resetAt: null },
          { id: "3p-5h", window: "5h", remainingFraction: 1, resetAt: null },
        ],
      },
    ],
  });
});

test("names Pi Metrics does not take, and limits that are switched off, are left out", () => {
  const groups = [
    { name: "Bad\u0007name", buckets: [{ name: "a", window: "5h" }] },
    {
      name: "Good",
      description: "Other\nModels within this group: Gemini 4 Neon.\nMore",
      buckets: [
        { name: "day", window: "daily" },
        { name: "off", window: "5h", disabled: true },
      ],
    },
  ];
  const observed = quotaObservation(
    { groups },
    { sessionId: "s", provider: "p", observedAt: new Date(), catalog: CATALOG },
  );
  assert.deepEqual(observed.groups, [
    {
      name: "Good",
      models: ["gemini-4-neon"],
      buckets: [{ id: "day", window: "daily", remainingFraction: null, resetAt: null }],
    },
  ]);
});

/** A tracker on a clock the test moves; `print` is what agy does. */
function track(t, print = () => USAGE) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const [read, reported] = [[], []];
  const tracker = new QuotaTracker({
    fetch: async (account) => {
      read.push(account);
      return print();
    },
    report: ({ provider }) => reported.push(provider),
    catalog: () => CATALOG,
  });
  t.after(() => tracker.dispose());
  const pass = async (seconds) => {
    t.mock.timers.tick(seconds * 1000);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return { tracker, read, reported, pass };
}

test("the quota is read once AGY's work has settled, for each account at most once a minute, and work after that counts too", async (t) => {
  const { tracker, read, reported, pass } = track(t);
  tracker.schedule("antigravity-1", "pi-1");
  await pass(3);
  tracker.schedule("antigravity-1", "pi-1");
  tracker.schedule("antigravity-2", "pi-1");
  await pass(3);
  assert.deepEqual(read, []);
  await pass(1);
  assert.deepEqual(read, ["antigravity-1", "antigravity-2"], "two turns in a row are one read");
  tracker.schedule("antigravity-1", "pi-1");
  await pass(50);
  assert.equal(read.length, 2);
  await pass(10);
  assert.deepEqual(read.slice(2), ["antigravity-1"]);
  assert.deepEqual(reported, read);
  tracker.schedule("antigravity-1", "pi-1");
  tracker.dispose();
  await pass(120);
  assert.equal(read.length, 3, "nothing is read once Pi quits");
});

for (const [name, answer] of [
  ["that failed", undefined],
  ["that cannot be read", "not json"],
])
  test(`an agy usage ${name} reports nothing`, async (t) => {
    const { tracker, read, reported, pass } = track(t, () => answer);
    tracker.schedule("antigravity-1", "pi-1");
    await pass(5);
    assert.deepEqual([read.length, reported.length], [1, 0]);
  });
