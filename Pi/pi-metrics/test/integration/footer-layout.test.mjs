import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { layoutFooter } from "../../src/footer/footer-layout.ts";
import { footerDetails } from "../../src/reports/details.ts";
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
  isSubscription: false,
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
const linesOf = (state, width) => layoutFooter(state, theme, width).lines;
const shown = (state, width = 180) => plain(linesOf(state, width));
const folded = (fields) => stateOf({ collapsed: true, ...fields });
const both = (fields) => [stateOf(fields), folded(fields)];
const detailsOf = (t, state) => footerDetails(state, theme, openEngine(t).engine.session);

test("it has three rows, folded one, and none is ever wider than the terminal", () => {
  const plain = { cwd: "/tmp/很长的目录/👩‍💻/Cafe\u0301/Orbit-in-Pi", name: "session title" };
  const crowded = {
    statuses: new Map([
      ["lsp", "LSP: restart failed"],
      ["bg", "12 bg tasks"],
      ["mcp", "MCP: 3 servers need sign-in"],
      ["git", "rebase in progress"],
    ]),
    cacheHit: 87,
    agentTotals: { ...emptyTotals(), cost: 1.234 },
    activeAgents: 3,
    isSubscription: true,
    totals: { ...emptyTotals(), input: 123_456_789, output: 98_765_432, cacheRead: 87_654_321, cost: 1234.5678 },
    context: { ...contextAt(98.7), pending: 5000 },
  };
  for (const fields of [plain, crowded])
    for (const state of both(fields)) {
      for (let width = 1; width <= 240; width++) {
        const { lines, button } = layoutFooter(state, theme, width);
        assert.equal(lines.length, state.collapsed ? 1 : 3);
        for (const line of lines) {
          assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} columns at ${width}`);
          assert.doesNotMatch(line, /[\r\n]/);
        }
        assert.ok(button.start >= 0 && button.start < button.end && button.end <= width);
      }
      assert.deepEqual(linesOf(state, 0), []);
    }
});

test("open, it shows where and what with a symbol for each figure; folded, the most urgent on one line", () => {
  const open = shown(stateOf());
  for (const symbol of ["◷", "↯", "↗", "↙", "◫", "◈", "◇"]) assert.ok(open.includes(symbol), symbol);
  assert.ok(linesOf(stateOf(), 180)[0].startsWith("\x1b[36m\x1b[1m/tmp/project"));
  assert.match(open, /\[▾ Collapse\]/);
  assert.match(shown(stateOf({ cwd: "/tmp/a/long/way/to/Orbit-in-Pi" }), 24).split("\n")[0], /Orbit-in-Pi/);
  const closed = shown(folded());
  assert.match(closed, /TTFT —.*TPS —.*CTX 24%.*\[▸ Expand\]/);
  assert.doesNotMatch(closed, /CACHE|LSP: idle/);
});

test("a status is hidden only when its exact words say that nothing happens", (t) => {
  const idle = new Map([
    ["lsp", "\x1b[90mLSP: idle\x1b[39m"],
    ["pi-background-task", "0 bg tasks"],
  ]);
  for (const state of both({ statuses: idle })) assert.doesNotMatch(shown(state), /idle|bg tasks/);
  const details = detailsOf(t, stateOf({ statuses: idle }));
  assert.match(details, /0 bg tasks \(hidden when idle\)/);
  assert.match(details, /LSP: idle \(hidden when idle\)/);
  const busy = new Map([
    ["lsp", "LSP: idle (server failed)"],
    ["other", "LSP: idle"],
    ["unknown", "Indexer idle: warning"],
    ["pi-background-task", "2 bg tasks"],
  ]);
  for (const state of both({ statuses: busy }))
    for (const text of busy.values()) assert.ok(shown(state, 240).includes(text), text);
  assert.doesNotMatch(detailsOf(t, stateOf({ statuses: busy })), /hidden when idle/);
});

test("what does not fit is counted and in the details, and warnings come before it", (t) => {
  const statuses = new Map(Array.from({ length: 20 }, (_, n) => [`worker-${n}`, `Worker ${n}: running`]));
  const fields = { recordingFailed: true, model: `provider/${"long-model".repeat(30)}`, statuses };
  for (const width of [40, 60, 100, 180]) assert.match(shown(stateOf(fields), width), /… \+\d+/);
  for (const state of both(fields)) assert.match(shown(state), /Metrics could not be saved/);
  const details = detailsOf(t, stateOf(fields));
  for (const text of ["CACHE R 8.2k", "Worker 19: running", fields.model, "Metrics could not be saved"])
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

test("folded, the speed comes before everything else, and the rest as far as it fits", (t) => {
  const state = folded({
    cwd: `/tmp/${"long-path/".repeat(30)}`,
    model: `provider/${"model-".repeat(30)}`,
    run: { runId: "r", state: "running", ttftMs: 840, elapsedMs: 30_000, effectiveTps: null },
    retainedRate: 38.4,
    context: contextAt(95),
    statuses: new Map([["worker", "2 tasks active"]]),
  });
  for (const width of [40, 60, 80, 100, 180]) {
    const line = shown(state, width);
    assert.match(line, /TTFT 840ms.*TPS 38\.4 · last/);
    if (width >= 60) assert.match(line, /CTX 95%/);
    if (width >= 80) assert.match(line, /2 tasks active/);
  }
  const details = detailsOf(t, state);
  for (const text of [state.cwd, state.model, "2 tasks active", "EFF TPS 38.4 tok/s · last"])
    assert.ok(details.includes(text), text);
  const settled = folded({ run: { state: "settled", ttftMs: 700, effectiveTps: 40 } });
  assert.match(shown(settled, 100), /TTFT 700ms.*TPS 40\.0.*CTX 24%.*provider\/model/);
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

test("costs name what agents added and what a plan covers, and the cache hit is known or a dash", () => {
  const agentTotals = { ...emptyTotals(), cost: 0.25, equivalentCost: 0.05 };
  assert.match(shown(stateOf({ agentTotals })), /COST \$0\.012 \(\+\$0\.250 \(incl\. \$0\.050 API-eq\)\)/);
  assert.match(shown(stateOf({ cacheHit: 94.6 })), /CACHE R 8\.2k · W 0 · HIT 95%/);
  assert.match(shown(stateOf()), /CACHE R 8\.2k · W 0 · HIT —/);
});
