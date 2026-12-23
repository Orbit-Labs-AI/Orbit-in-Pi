import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { cellWidth } from "../../src/dashboard-view/cells.ts";
import { makeRichSnapshot } from "../support/dashboard-fixture.mjs";
import { display } from "../support/dashboard-host.mjs";

const findRow = (screen, label) => {
  const row = screen.split("\n").findIndex((line) => line.includes(label));
  assert.notEqual(row, -1, label);
  return row;
};
const includes = (view, ...labels) => {
  for (const label of labels) assert.ok(view.includes(label), "missing: " + label);
};

test("the dashboard measures pictographs as Pi does and no character narrower than Pi", async () => {
  const { visibleWidth } = await import("@earendil-works/pi-tui");
  const wrong = [];
  for (let cp = 0x20; cp <= 0x10ffff; cp++) {
    const ch = String.fromCodePoint(cp);
    if (/[\p{Unassigned}\p{Surrogate}]/u.test(ch)) continue;
    const [own, host] = [cellWidth(ch), visibleWidth(ch)];
    if (own < host || (own !== host && /\p{Emoji}/u.test(ch))) wrong.push(cp.toString(16));
  }
  assert.deepEqual(wrong, []);
  for (const text of ["⚡3", "✅ done", "⭐️", "⚠ low", "⚠️ low", "🇨🇳", "👩‍💻", "1️⃣"])
    assert.equal(cellWidth(text), visibleWidth(text), text);
});

test("every tab and its details fit the terminal and strip controls from untrusted text", async () => {
  const { visibleWidth } = await import("@earendil-works/pi-tui");
  const snap = makeRichSnapshot();
  snap.session.sessionName = "ok\x1b]2;pwn\x07\nnext\x1b[2J";
  snap.agents.nodes[1].label = "工程师👩‍💻 Cafe\u0301 ".repeat(40);
  for (const turn of snap.turns) turn.harnessInjectionCount = 3;
  snap.trajectory.events = snap.trajectory.points.map((point, i) => ({
    ...snap.trajectory.events[0],
    id: "stop-" + i,
    stepIndex: point.stepIndex,
    kind: i % 2 ? "abort" : "error",
  }));
  for (const truecolor of [true, false]) {
    const { keys, lines, screen } = display(snap, { look: { theme: truecolor ? "dark" : "light", truecolor } });
    keys("2", "down", "enter", "3", "end", "space", "4", "end", "up", "enter", "6", "down", "down", "enter");
    for (const tab of "123456") {
      keys(tab);
      for (const cols of [40, 44, 55, 60, 80, 110, 120, 140, 200, 220]) {
        for (const rows of [16, 18, 32, 40, 60]) {
          const frame = lines(cols, rows);
          assert.equal(frame.length, rows);
          for (const row of frame) {
            assert.ok(cellWidth(row) <= cols && visibleWidth(row) <= cols, tab + " at " + cols + "x" + rows);
            assert.doesNotMatch(row, /[\r\n]|\x1b\]|\x1b\[2J|pwn/);
          }
        }
      }
      assert.match(screen(), /ok next/);
    }
  }
});

test("even a pane smaller than the preferred layout cannot overflow during a resize", async () => {
  const { visibleWidth } = await import("@earendil-works/pi-tui");
  const { keys, lines } = display(makeRichSnapshot());
  for (const tab of "123456?") {
    keys(tab);
    for (const [cols, rows] of [
      [19, 7],
      [10, 12],
      [8, 5],
      [1, 1],
      [0, 2],
      [7, 0],
    ]) {
      const frame = lines(cols, rows);
      assert.equal(frame.length, rows);
      for (const row of frame) assert.ok(visibleWidth(row) <= cols, `tab ${tab} at ${cols}×${rows}`);
    }
  }
});

test("names from a model, an agent or a script stay on one safe line", () => {
  const snap = makeRichSnapshot();
  const label = "a\x1b]2;unwanted\x07\x1b[2J\nb";
  snap.model.settings = { ...snap.model.settings, codemodeMode: label };
  const d = display(snap, {
    ask(q, receive) {
      if (q.kind === "agent")
        return receive({ node: snap.agents.nodes[0], requests: [{ state: label, stopReason: label, model: label }] });
      if (q.kind === "turn") return receive({ ...snap.turns[1], model: label, sections: [] });
      receive(null);
    },
  });
  const check = (expected) => {
    const output = d.lines(140, 44);
    assert.doesNotMatch(output.join(""), /unwanted|\x1b\]|\x1b\[2J|[\r\n]/);
    assert.match(plain(output.join("\n")), expected);
  };
  check(/Codemode +a b/);
  d.keys("2", "enter");
  check(/1 {2}a b +a b +a b/);
  d.keys("4", "end", "up");
  check(/:\d\d {2}a b/);
});

test("the overview opens with the key figures, and its groups say the rest; the scope changes by key and click", () => {
  const snap = makeRichSnapshot();
  snap.model = {
    ...snap.model,
    inputModalities: ["text", "image"],
    inputLimits: { maxRequestBytes: 32 * 1024 * 1024, imagesPerMessage: 20, imagesPerRequest: null },
  };
  const { screen, keys, point } = display(snap);
  const [names, values, remarks] = screen(134, 44).split("\n").slice(3, 6);
  assert.match(names, /^ Cost +Speed +Context left +Agents running/);
  assert.match(values, /^ \$0\.760 +84\.2 tok\/s +384k +2 *$/);
  assert.match(remarks, /the cache saved \$0\.812 \(52%\) +now ≈68\.4 tok\/s, TTFT 420ms +25% of 512k used +of 8/);
  includes(
    screen(134, 44),
    "11.9ms",
    "2 × 429 · 1 × 503",
    "1.21s median · 2.89s p95",
    "! 1 evicted · 1 in part",
    "subscription",
    "xhigh · sent as max",
    "text, image · 32 MB per request · 20 images per message",
  );
  point(130, 0);
  assert.match(screen(134, 44), /main session only[^]*Cost [^\n]*\n \$0\.642/);
  keys("a");
  includes(screen(134, 44), "all agents");
});

test("groups stand side by side where there is room, else below each other, whole, and the rest is named", () => {
  const { screen, keys } = display(makeRichSnapshot());
  assert.match(screen(134, 44), /\n Spent by {50,}Requests/);
  assert.match(screen(72, 60), /\n Spent by *\n/);
  const low = screen(72, 20);
  assert.match(low, /Spent by[^]*Translator[^]*↓ Requests, Tokens, Cache, Models, Time, Model/);
  assert.doesNotMatch(low, /TTFT on a hit/);
  keys("down");
  assert.match(screen(72, 20), /HTTP errors[^]*↑ Spent by {3}↓ Tokens/);
  keys("end");
  assert.match(screen(72, 20), /Per 1M tokens/);
  keys("home");
  assert.equal(screen(72, 20), low);
});

test("the tabs can be clicked at every width and keep their state; the open one always has its whole name", () => {
  const { screen, keys, point } = display(makeRichSnapshot());
  for (const [width, bar] of [
    [134, /1 Overview {3}2 Agents ●2 {3}3 Context/],
    [80, /1 Overview 2 Agents ●2 3 Context/],
    [60, /1 Overview 2 Agt ●2 3 Ctx/],
  ]) {
    keys("1");
    assert.match(screen(width, 30).split("\n")[1], bar);
    const shown = ["Spent by", "turns +", "Contents", "Turns and context", "sent anew", "Calls"];
    for (const [i, words] of shown.entries()) {
      const tabs = screen(width, 30).split("\n")[1];
      point(tabs.indexOf(i + 1 + " ") + 1, 1);
      assert.match(screen(width, 30), new RegExp(words), words);
    }
  }
  keys("+", "tab");
  includes(screen(), "Spent by");
  keys("shift+tab");
  includes(screen(), "2× zoom");
});

test("help intercepts keys and Escape dismisses it; Ctrl+C always closes and r refreshes", () => {
  let closes = 0,
    refreshes = 0;
  const { keys, screen } = display(null, { close: () => closes++, refresh: () => refreshes++ });
  includes(screen(), "Connecting to the session");
  keys("?", "3", "r");
  includes(screen(), "another tab", "zoom into its calls");
  assert.equal(refreshes, 0);
  keys("escape", "r", "q", "?", "ctrl+c");
  assert.equal(refreshes, 1);
  assert.equal(closes, 2);
});

test("folding a branch hides descendants but not siblings; clicking a selected row opens its own requests", () => {
  const snap = makeRichSnapshot();
  const child = snap.agents.nodes[1];
  snap.agents.nodes.push(
    { ...child, agentKey: "nested", parentAgentKey: child.agentKey, label: "Nested worker", exitCode: 3 },
    { ...child, agentKey: "leaf", parentAgentKey: "nested", label: "Deep leaf" },
  );
  const { keys, screen, selected, point, questions } = display(snap);
  keys("2");
  includes(screen(), "perf-architect", "◌ explorer (aborted)", "Nested worker exit 3", "Deep leaf", "◌ 1 stopped");
  assert.doesNotMatch(screen(), /Kinds/, "each kind has one agent, so its row would say the same again");
  const row = findRow(screen(), "perf-architect");
  point(8, row);
  includes(selected(), "perf-architect");
  keys("space");
  assert.doesNotMatch(screen(), /Nested worker|Deep leaf/);
  includes(screen(), "explorer (aborted)");
  keys("right");
  includes(screen(), "Deep leaf");
  point(4, row);
  includes(screen(), "Requests of perf-architect", "91.5 tok/s");
  assert.deepEqual(questions.at(-1), { kind: "agent", agentKey: child.agentKey });
  keys("escape");
  assert.doesNotMatch(screen(), /Requests of/);
  snap.agents.byMode[1].agents = 3;
  const several = display(snap);
  several.keys("2");
  assert.match(several.screen(), /Kinds[^]*× 3/);
});

test("context categories open in token order and an item takes the reader to its exact block", () => {
  const { keys, screen, point, selected, questions } = display(makeRichSnapshot());
  keys("3");
  const view = screen();
  assert.match(
    view,
    /Tool Calls & Results +44k[^]*System Prompt +6\.2k[^]*Skills +1\.9k[^]*Not loaded[^]*Hidden direct tools/,
  );
  point(5, findRow(view, "Harness-Injected Context"));
  keys("down", "down");
  includes(selected(), "ephemeral context hook  hook");
  keys("left");
  includes(selected(), "Harness-Injected Context");
  assert.doesNotMatch(screen(), /ephemeral context hook/);
  keys("right");
  point(8, findRow(screen(), "rex_terminal section"));
  assert.deepEqual(questions.at(-1), { kind: "context", blockId: "sys:rex_terminal" });
  assert.match(screen(), /Harness[^]*Garden map preview/);
});

test("the Inspector lists the texts of the system, and a click on a filter shows those of the tools alone", () => {
  const { keys, screen, point } = display(makeRichSnapshot());
  keys("4");
  includes(screen(), "preamble", "available_skills", "rex_terminal");
  const row = findRow(screen(), " Compaction");
  point(screen().split("\n")[row].indexOf("Tools") + 1, row);
  includes(screen(134), "codemode (only mode)");
  assert.doesNotMatch(screen(), /preamble|available_skills|rex_terminal/);
});

test("Inspector keeps spaces in a phrase and Backspace removes a whole displayed character", () => {
  const { screen, keys, selected } = display(makeRichSnapshot());
  keys("4", "/", ..."Running", "space", ..."codemode", "👩", "\u200d", "💻");
  includes(screen(), "Search: Running codemode👩‍💻▏");
  keys("backspace");
  const clean = screen();
  assert.ok(clean.isWellFormed());
  includes(clean, "Search: Running codemode▏");
  keys("e", "\u0301", "backspace", "enter");
  includes(selected(), "Running codemode");
  keys("/", "🙂", "backspace");
  assert.ok(screen().isWellFormed());
  includes(screen(), "Search: Running codemode▏");
});

test("Inspector reads beside its list, folds, and keeps the selected turn when the pane narrows", () => {
  const { keys, point, screen, selected, questions } = display(makeRichSnapshot());
  keys("4");
  point(5, findRow(screen(), "Running codemode"));
  assert.match(screen(), /Turn 2 [^]*Assistant [^]*74k[^]*\$0\.128/);
  includes(screen(), "rex-reminder", "Exact harness-injected context body", "Assistant Response");
  assert.deepEqual(questions.at(-1), { kind: "turn", entryId: "e-2" });
  assert.doesNotMatch(screen(), /Internal reasoning steps/);
  keys("enter", "x", "w");
  includes(screen(), "Internal reasoning steps");
  includes(screen(65, 22), "Turn 2");
  keys("escape", "/", "w", "o", "r", "k", "enter");
  includes(selected(65, 22), "Running codemode");
  keys("escape", "f");
  includes(screen(65, 22), "preamble");
});

test("the trajectory goes to the step one clicks, back to the latest, and tells what happened", () => {
  const { keys, screen, point } = display(makeRichSnapshot());
  keys("5");
  includes(screen(), "3 of 3", "25k cached, 12k new", "! cache evicted", "↻ HTTP 429 retry", "◆ Context compacted");
  keys("left");
  includes(screen(), "2 of 3");
  // The columns begin at the ninth cell; every row of the chart takes the click.
  point(10, findRow(screen(), "sent anew") + 2);
  includes(screen(), "1 of 3");
  keys("end");
  includes(screen(), "3 of 3");
});

test("Codemode shows the calls on one time line, and what a click on one of them tells", () => {
  const { keys, screen, point, questions } = display(makeRichSnapshot());
  keys("6");
  assert.match(screen(134, 37), /Scripts running[^]*2 tools and 1 model at work +2\.9× faster than one by one/);
  assert.match(screen(), /tools\.read +650ms +━+[^]*classify {2}gemini-3\.8-flash +1\.62s +─+━+─* +\$0\.009/);
  keys("+", "enter");
  assert.deepEqual(questions.at(-1), { kind: "codemode", callId: "cm-1", spanId: "cm-1/1" });
  includes(screen(), "2× zoom");
  point(8, findRow(screen(), "1.62s"));
  includes(screen(), "google/gemini-3.8-flash", "from 300ms to 1.92s", "Result");
  includes(screen(60, 24), "$0.009");
  keys("escape", "-");
  assert.doesNotMatch(screen(), /Arguments/);
});
