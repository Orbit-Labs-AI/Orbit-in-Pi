import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { layoutFooter } from "../../src/footer/footer-layout.ts";
import { footerDetails, reportText } from "../../src/reports/details.ts";
import { emptyTotals } from "../../src/usage/totals.ts";
import { openEngine } from "../support/engine.mjs";
import { plain } from "../support/session.mjs";

const COLORS = { accent: 36, warning: 33, error: 31 };
const theme = {
  fg: (color, value) => `\x1b[${COLORS[color] ?? 90}m${value}\x1b[39m`,
  bold: (value) => `\x1b[1m${value}\x1b[22m`,
};
const contextAt = (percent) => ({
  tokens: percent * 2000,
  contextWindow: 200_000,
  percent,
  pending: 0,
  basis: "reported",
});
const stateOf = (fields) => ({
  cwd: "/tmp/project",
  branch: "feature/demo",
  name: undefined,
  model: "provider/model",
  billing: null,
  thinking: "high",
  request: undefined,
  latest: undefined,
  run: undefined,
  retainedRate: null,
  context: contextAt(24),
  cacheHit: null,
  totals: { ...emptyTotals(), input: 12_000, output: 2100, cacheRead: 8200, cost: 0.012 },
  agentTotals: emptyTotals(),
  unresolvedOverlap: false,
  latestAgent: undefined,
  activeAgents: 0,
  rejectedReports: 0,
  quota: undefined,
  recordingFailed: false,
  statuses: new Map([["lsp", "\x1b[90mLSP: idle\x1b[39m"]]),
  collapsed: false,
  ...fields,
});
const controls = { more() {}, toggle() {} };
const layout = (state, width, rows = 40) => layoutFooter(state, theme, width, rows, controls);
const linesOf = (state, width) => layout(state, width).map((line) => line.text);
const shown = (state, width = 180) => plain(linesOf(state, width));
const folded = (fields) => stateOf({ collapsed: true, ...fields });
const both = (fields) => [stateOf(fields), folded(fields)];
const detailsOf = (t, state) => reportText(footerDetails(state, openEngine(t).engine.session));

test("it has three rows, folded one, and none is ever wider than the terminal", () => {
  const plain = { cwd: "/tmp/很长的目录/👩‍💻/Cafe\u0301/Orbit-in-Pi", name: "session title" };
  const crowded = {
    statuses: new Map([
      ["lsp", "LSP: restart failed"],
      ["index", "12 files left"],
      ["mcp", "MCP: 3 servers need sign-in"],
      ["git", "rebase in progress"],
    ]),
    cacheHit: 87,
    agentTotals: { ...emptyTotals(), cost: 1.234 },
    activeAgents: 3,
    billing: "plan",
    totals: { ...emptyTotals(), input: 123_456_789, output: 98_765_432, cacheRead: 87_654_321, cost: 1234.5678 },
    context: { ...contextAt(98.7), pending: 5000 },
  };
  for (const fields of [plain, crowded])
    for (const state of both(fields)) {
      for (let width = 1; width <= 240; width++) {
        const drawn = layout(state, width);
        const lines = drawn.map((line) => line.text);
        assert.equal(lines.length, state.collapsed ? 1 : 3);
        for (const line of lines) {
          assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} columns at ${width}`);
          assert.doesNotMatch(line, /[\r\n]/);
        }
        assert.equal(drawn[0].at(width - 1), controls.toggle);
      }
      assert.deepEqual(linesOf(state, 0), []);
    }
});

test("open, it shows where and what with a symbol for each figure; folded, the most urgent on one line", () => {
  const open = shown(stateOf());
  for (const symbol of ["◷", "↯", "↗", "↙", "◫", "◈", "◇"]) assert.ok(open.includes(symbol), symbol);
  assert.ok(linesOf(stateOf(), 180)[0].startsWith("\x1b[36m\x1b[1m/tmp/project"));
  assert.match(open, /\[▾ Collapse\]/);
  assert.match(shown(stateOf({ cwd: "/tmp/a/long/way/to/Orbit-in-Pi" }), 32), /More/);
  const closed = shown(folded());
  assert.match(closed, /TTFT —.*TPS —.*CTX 24%.*\[▸ Expand\]/);
  assert.doesNotMatch(closed, /CACHE|LSP: idle/);
});

test("a status is hidden only when its exact words say that nothing happens", (t) => {
  for (const state of both({})) assert.doesNotMatch(shown(state), /LSP: idle/);
  const details = detailsOf(t, stateOf());
  assert.match(details, /LSP: idle \(hidden when idle\)/);
  const busy = new Map([
    ["lsp", "LSP: idle (server failed)"],
    ["other", "LSP: idle"],
    ["unknown", "Indexer idle: warning"],
  ]);
  for (const state of both({ statuses: busy }))
    for (const text of busy.values()) assert.ok(shown(state, 240).includes(text), text);
  assert.doesNotMatch(detailsOf(t, stateOf({ statuses: busy })), /hidden when idle/);
});

test("what does not fit is counted and in the details, and warnings come before it", (t) => {
  const statuses = new Map(Array.from({ length: 20 }, (_, n) => [`worker-${n}`, `Worker ${n}: running`]));
  const fields = { recordingFailed: true, model: `provider/${"long-model".repeat(30)}`, statuses };
  for (const width of [40, 60, 100, 180]) assert.match(shown(stateOf(fields), width), /More/);
  for (const state of both(fields)) assert.match(shown(state), /Metrics could not be saved/);
  const details = detailsOf(t, stateOf(fields));
  for (const text of ["CACHE R 8200", "Worker 19: running", fields.model, "Metrics could not be saved"])
    assert.ok(details.includes(text), text);
});

test("folded, a context that is nearly full stays beside a long model name and what other extensions say", () => {
  for (const width of [60, 80])
    for (const [percent, color] of [
      [75, 33],
      [95, 31],
    ])
      for (const statuses of [new Map(), new Map([["lsp", "LSP: indexing"]])]) {
        const state = folded({ model: "anthropic/claude-sonnet-4-6", context: contextAt(percent), statuses });
        assert.ok(linesOf(state, width)[0].includes(`\x1b[${color}m◫ CTX ${percent}%`));
        if (statuses.size) assert.match(shown(state, width), /LSP: indexing/);
      }
});

test("folded, the current risk comes first and the rate keeps its basis", (t) => {
  const state = folded({
    cwd: `/tmp/${"long-path/".repeat(30)}`,
    model: `provider/${"model-".repeat(30)}`,
    run: { run: "r", state: "running", effectiveTps: null },
    latest: { run: "r", ttftMs: 840, provider: "provider", model: "model" },
    retainedRate: 38.4,
    context: contextAt(95),
    statuses: new Map([["worker", "2 tasks active"]]),
  });
  for (const width of [40, 60, 80, 100, 180]) {
    const line = shown(state, width);
    assert.match(line, /95%.*TTFT 840ms.*TPS 38\.4 · last/);
    if (width >= 60) assert.match(line, /CTX 95%/);
    if (width >= 80) assert.match(line, /2 tasks active/);
  }
  const details = detailsOf(t, state);
  for (const text of [state.cwd, state.model, "2 tasks active", "EFF TPS 38.4 tok/s", "Last measured rate."])
    assert.ok(details.includes(text), text);
  const settled = folded({
    run: { state: "settled", effectiveTps: 40 },
    latest: { ttftMs: 700, provider: "provider", model: "model" },
  });
  assert.match(shown(settled, 100), /TTFT 700ms.*TPS 40\.0.*CTX 24%.*provider\/model/);
});

test("on the one line of a phone the cost stays longer than the name of the model", () => {
  const state = stateOf({
    run: { state: "settled", effectiveTps: 201.1 },
    latest: { ttftMs: 208, provider: "provider", model: "model" },
  });
  const line = (columns) => plain(layout(state, columns, 10).map(({ text }) => text));
  for (const columns of [40, 48, 60, 72]) assert.match(line(columns), /TTFT 208ms.*24%.*\$0\.012/, String(columns));
  assert.match(line(72), /\$0\.012 provider\/model/);
});

test("nothing in a path, a name or a status is a command to the terminal", (t) => {
  const injection = "\n\x1b]2;private-title\x07\x1b[2Jcontent";
  const statuses = new Map([
    ["lsp", "LSP: idle\nwarning"],
    ["other", injection],
  ]);
  const fields = { cwd: `/tmp/${injection}`, model: injection, branch: injection, name: injection, statuses };
  for (const state of both(fields))
    for (const line of linesOf(state, 180)) assert.doesNotMatch(line, /[\r\n]|\x1b\]|\x1b\[2J/);
  assert.doesNotMatch(detailsOf(t, stateOf(fields)), /\x1b|hidden when idle/);
});

test("a phone separates metered cost from what the plan covers, including the agents", (t) => {
  const state = stateOf({
    totals: { ...emptyTotals(), cost: 0.179, equivalentCost: 0.016 },
    agentTotals: { cost: 0.001, equivalentCost: 0.001 },
  });
  for (const width of [40, 180]) assert.match(shown(state, width), /COST \$0\.163 · PLAN ≈\$0\.017/);
  assert.match(plain(layout(state, 40, 10).map((line) => line.text)), /\$0\.163 · PLAN ≈\$0\.017/);
  const details = detailsOf(t, state);
  assert.match(details, /COST +\$0\.163 · PLAN ≈\$0\.016/);
  assert.match(details, /Other agents +\$0 · PLAN ≈\$0\.001/);
  const agentTotals = { cost: 0.25, equivalentCost: 0.05 };
  assert.match(shown(stateOf({ agentTotals })), /COST \$0\.212 · PLAN ≈\$0\.050/);
});

test("a phone shows what a plan covers beside the time, or the time with its labels", () => {
  const onPlan = (equivalentCost, cost = equivalentCost) => ({ totals: { ...emptyTotals(), cost, equivalentCost } });
  assert.match(shown(folded(onPlan(13.146)), 40), /◷— ↯— ◫24% \$0 · PLAN ≈\$13\.146 +/);
  assert.match(shown(folded(onPlan(1298.7, 1333.268)), 40), /TTFT — TPS — ◫24% +More/);
  assert.match(shown(stateOf(onPlan(134.567)), 40), /COST \$0 · PLAN ≈\$134\.567/);
});

test("the cache hit is known or a dash", () => {
  assert.match(shown(stateOf({ cacheHit: 94.6 })), /CACHE R 8\.2k · W 0 · HIT 95%/);
  assert.match(shown(stateOf()), /CACHE R 8\.2k · W 0 · HIT —/);
});

test("a paid request and the numeric context risk survive every phone layout", (t) => {
  const state = stateOf({
    billing: "payg",
    model: "long-provider/" + "x".repeat(100),
    context: contextAt(98.7),
    recordingFailed: true,
  });
  for (const columns of [32, 40, 48, 60, 80, 100, 120, 160, 240])
    for (const rows of [10, 15, 24, 45, 80]) {
      const frame = layout(state, columns, rows);
      const text = plain(frame.map((line) => line.text));
      assert.equal(frame.length, rows < 16 ? 1 : 3);
      assert.match(text, /98\.7%/);
      assert.match(text, /More/);
      if (rows >= 16) assert.match(text, /\(payg\)/);
    }
  const details = detailsOf(t, state);
  assert.ok(details.includes(state.model + " (payg)"));
});
