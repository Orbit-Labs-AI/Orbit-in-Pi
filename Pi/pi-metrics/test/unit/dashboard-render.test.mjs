import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { fmtMs, fmtTok } from "../../src/dashboard-view/format.ts";
import { formatTime, formatTokens } from "../../src/format.ts";
import { makeRichSnapshot } from "../support/dashboard-fixture.mjs";
import { display } from "../support/dashboard-host.mjs";

const includes = (view, ...labels) => {
  for (const label of labels) assert.ok(view.includes(label), `missing: ${label}\n${view}`);
};

test("names from a model, an agent or a script stay on one safe line", () => {
  const snap = makeRichSnapshot();
  const label = "a\x1b]2;unwanted\x07\x1b[2J\nb";
  snap.model.settings = { ...snap.model.settings, codemodeMode: label };
  for (const turn of snap.turns) turn.model = label;
  const d = display(snap, {
    ask: (_question, receive) =>
      receive({ requests: [{ state: label, stopReason: label, model: label }], sections: [] }),
  });
  const check = (expected) => {
    const output = d.lines(140, 60);
    assert.doesNotMatch(output.join(""), /unwanted|\x1b\]|\x1b\[2J|[\r\n]/);
    assert.match(plain(output.join("\n")), expected);
  };
  check(/Codemode +a b/);
  d.keys("2", "down", "enter");
  check(/1 {2}a b, a b +a b/);
  d.keys("4", "up");
  check(/:\d\d · a b/);
});

test("the overview opens with the key figures, and its groups say the rest; the scope changes by key and click", () => {
  const snap = makeRichSnapshot();
  snap.model = {
    ...snap.model,
    inputModalities: ["text", "image"],
    inputLimits: { maxRequestBytes: 32 * 1024 * 1024, imagesPerMessage: 20, imagesPerRequest: null },
  };
  const { screen, keys, clickOn } = display(snap);
  const [names, values, remarks] = screen(134, 60).split("\n").slice(3, 6);
  assert.match(names, /^ {2}Cost +Speed +Context left +Agents running/);
  assert.match(values, /^ {2}\$0\.760 +84\.2 tok\/s +384k +2 *$/);
  assert.match(remarks, /with all agents +now ≈68\.4 tok\/s · TTFT 420ms +25% of 512k used +of 8/);
  includes(
    screen(134, 60),
    "cache saved $0.812 (52%)",
    "11.9ms per token",
    "2 × 429 · 1 × 503",
    "1.21s median · 2.89s p95",
    "! 1 evicted · 1 in part",
    "anthropic/claude-opus-5-5 · subscription",
    "xhigh · sent as max",
    "text, image · 32 MB per request",
    "14 tools, 1 skill, 1 prompt",
    "/fixture/garden",
  );
  assert.doesNotMatch(
    screen(134, 60),
    /at most.*thinking|32k at most/,
    "a budget is no ceiling for a model that adapts",
  );
  clickOn("main session alone");
  assert.match(screen(134, 60), /Cost [^\n]*\n {2}\$0\.642 [^\n]*\n {2}main session alone/);
  keys("a");
  includes(screen(134, 60), "$0.760");
});

test("the Speed figure says that a request waits only while one does, and for how long", () => {
  const snap = makeRichSnapshot();
  const { latency } = snap.telemetry;
  const speed = (figures) => {
    const shown = { ...snap, telemetry: { ...snap.telemetry, latency: { ...latency, ...figures } } };
    return display(shown).screen(134, 40).split("\n").slice(3, 7).join("\n");
  };
  assert.match(speed({ waitingMs: 5610, activeTtftMs: null, liveObsTps: null }), /waiting 5\.61s/);
  const inTool = speed({ waitingMs: null, activeTtftMs: null, liveObsTps: null });
  assert.doesNotMatch(inTool, /waiting/);
  assert.match(inTool, /TTFT 1\.18s/);
});

test("a number takes the next unit before it shows a thousand of its own", () => {
  const shown = {
    tokens: [999, 1000, 9960, 999_499, 999_998, 1_000_000].map(fmtTok),
    footer: [999, 999_499, 999_998, 1_000_000].map(formatTokens),
    times: [999.4, 999.6, 59_940, 59_970, 3_599_900].map(fmtMs),
    waits: [999.4, 999.6].map(formatTime),
  };
  assert.deepEqual(shown, {
    tokens: ["999", "1k", "10k", "999k", "1M", "1M"],
    footer: ["999", "999k", "1M", "1M"],
    times: ["999ms", "1.00s", "59.9s", "1m", "1h"],
    waits: ["999ms", "1.00s"],
  });
});

test("groups stand side by side where there is room, and each of them can be scrolled to", () => {
  const { screen, keys, clickOn } = display(makeRichSnapshot());
  assert.match(screen(134, 60), /\n {2}Spent by [^\n]{40,}Requests/);
  assert.match(screen(240, 60), /\n {2}Spent by [^\n]{40,}Requests [^\n]{40,}Context/);
  assert.match(screen(72, 60), /\n {2}Spent by +\$0\.760 *\n/);
  const low = screen(72, 20);
  assert.doesNotMatch(low, /Per 1M tokens/);
  keys("end");
  assert.match(screen(72, 20), /Per 1M tokens/);
  keys("home");
  assert.equal(screen(72, 20), low);
  clickOn("PgDn");
  assert.notEqual(screen(72, 20), low);
});

test("a rate that is the last one known, no price and no window say so instead of a number", () => {
  const snap = makeRichSnapshot();
  Object.assign(snap.telemetry.latency, { effTps: null, retainedEffTps: 81, liveObsTps: null, activeTtftMs: null });
  Object.assign(snap.context, { usedTokens: 5000, contextWindow: null, remainingTokens: null, percent: null });
  snap.model.contextWindow = null;
  snap.agents = { ...snap.agents, totalAgents: 1, nodes: snap.agents.nodes.slice(0, 1) };
  const { screen, keys } = display(snap);
  assert.match(screen(134, 60), /Last speed[^]*81\.0 tok\/s/);
  assert.match(screen(134, 60), /the last one known/);
  assert.match(screen(134, 60), /Cache hit/, "without agents the cache is worth the place");
  assert.doesNotMatch(screen(134, 60), /Spent by|main session alone|Context left/);
  const before = screen(134, 60);
  keys("a");
  assert.equal(screen(134, 60), before, "there is no other scope");
});

test("a context no reply has counted passes for an estimate, wherever it is shown", () => {
  const snap = makeRichSnapshot();
  snap.context.isEstimated = true;
  const { screen, keys } = display(snap);
  assert.match(screen(134, 60), /≈25% of 512k used/);
  assert.match(screen(134, 60), /≈25\.1% +128k of 512k · estimated/);
  keys("3");
  assert.match(screen(134, 60), /Used, estimated[^]*≈128k/);
});

test("the Agents tab keeps a plan beside each amount it covers on a phone", () => {
  const snap = makeRichSnapshot();
  const { nativeTotals, unattributedChildTotals, grandTotals } = snap.telemetry;
  for (const totals of [nativeTotals, unattributedChildTotals, grandTotals]) totals.equivalentCost = totals.cost;
  const { keys, screen } = display(snap);
  keys("2");
  const phone = screen(40, 26);
  assert.match(phone, /Cost of agents +\$0\.118 +on plan/);
  assert.match(phone, /All together +\$0\.760 +on plan/);
});

test("a figure that two tabs show is the same in both, and a count beside another one says what it counts", () => {
  const snap = makeRichSnapshot();
  const { context } = snap;
  const at = (tab) => {
    const { keys, screen } = display(snap);
    keys(tab);
    return screen(60, 80);
  };
  const absent = (tab) => /Not loaded +~(\S+)/.exec(at(tab))?.[1];
  context.usedTokens *= 3;
  assert.equal(absent("3"), "19k", "scaled like the texts that are in the context");
  assert.equal(absent("1"), absent("3"));
  // Pi counts nothing before the first request, but the texts it will send have a length.
  Object.assign(context, { usedTokens: 0, percent: 0, isEstimated: true });
  assert.match(at("3"), /System Prompt +6\.2k/);
  assert.equal(absent("1"), absent("3"));
  snap.telemetry.perModel = [{ ...snap.telemetry.perModel[0], requests: 30 }];
  snap.listTotals.points = 24;
  assert.match(at("1"), /Requests +30 +24 replies/, "the others kept the cache warm, or made a summary");
});

test("help answers any tab's keys and leads back to where one was; Ctrl+C always closes and r refreshes", () => {
  let closes = 0;
  let refreshes = 0;
  const connecting = display(null, { close: () => closes++, refresh: () => refreshes++ });
  includes(connecting.screen(), "Connecting to the session");
  const { keys, screen } = display(makeRichSnapshot(), { close: () => closes++, refresh: () => refreshes++ });
  keys("4", "?");
  includes(screen(110, 60), "another tab", "zoom into the calls", "behind More");
  keys("escape");
  includes(screen(), "turns, context");
  keys("?", "3");
  includes(screen(), "contents");
  assert.deepEqual([refreshes, closes], [0, 0]);
  keys("r", "escape", "escape");
  assert.deepEqual([refreshes, closes], [1, 0], "Escape in a tab closes nothing");
  keys("q");
  assert.equal(closes, 1);
  connecting.keys("?", "ctrl+c");
  assert.equal(closes, 2);
});

test("folding a branch hides descendants but not siblings, and an agent opens with its requests", () => {
  const snap = makeRichSnapshot();
  const child = snap.agents.nodes[1];
  snap.agents.nodes.push(
    { ...child, agentKey: "nested", parentAgentKey: child.agentKey, label: "Nested worker", exitCode: 3 },
    { ...child, agentKey: "leaf", parentAgentKey: "nested", label: "Deep leaf" },
  );
  const { keys, screen, selected, clickOn, questions } = display(snap);
  keys("2");
  includes(screen(110, 24), "perf-architect", "explorer (aborted)", "Nested worker exit 3", "Deep leaf");
  includes(screen(110, 40), "Not finished", "◌ 1 stopped");
  keys("down");
  assert.match(selected(110, 24), /perf-architect/);
  clickOn("fold");
  assert.doesNotMatch(screen(110, 24), /Nested worker|Deep leaf/);
  includes(screen(110, 24), "explorer (aborted)");
  keys("right");
  includes(screen(110, 24), "Deep leaf");
  keys("down", "down", "left");
  assert.match(selected(110, 24), /Nested worker/, "Left goes to the agent that started it");
  keys("left", "left");
  assert.match(selected(110, 24), /perf-architect/);
  clickOn("perf-architect");
  includes(screen(110, 24), "running · swarm · anthropic/claude-opus-5-5", "complete, stop", "91.5 tok/s");
  assert.deepEqual(questions.at(-1), { kind: "agent", agentKey: child.agentKey });
  keys("escape");
  assert.doesNotMatch(screen(110, 24), /complete, stop/);
});

test("context categories stand in token order, unfold by a tap, and a text in them opens in full", () => {
  const { keys, screen, clickOn, selected, questions } = display(makeRichSnapshot());
  keys("3");
  assert.match(
    screen(110, 24),
    /Tool Calls & Results +44k[^]*34\.3%[^]*in part[^]*System Prompt +6\.2k[^]*Skills +1\.9k[^]*Not loaded: Tools/,
  );
  clickOn("Harness-Injected Context");
  keys("down", "down");
  assert.match(selected(110, 24), /ephemeral context hook \(hook\) .*new/);
  keys("left");
  assert.match(selected(110, 24), /Harness-Injected Context/);
  assert.doesNotMatch(screen(110, 24), /ephemeral context hook/);
  keys("right");
  clickOn("rex_terminal section");
  assert.deepEqual(questions.at(-1), { kind: "context", blockId: "sys:rex_terminal" });
  assert.match(screen(110, 24), /harness · 2\.4k tokens · 9,600 characters · cached[^]*Garden map preview/);
  keys("escape", "end", "enter", "end");
  assert.match(selected(110, 24), /review/, "what is not loaded can be looked at too");
  assert.doesNotMatch(screen(110, 24), /17 tools/, "a skill is no tool");
});

test("a category shows its largest texts first beside the list, without a question to Pi", () => {
  const { keys, screen, questions } = display(makeRichSnapshot());
  keys("3");
  assert.match(
    screen(160, 40),
    /│ {3}largest first +tokens[^]*│ {3}Result: codemode #3 +43k[^]*│ {3}Tool Calls #2 +900/,
  );
  assert.deepEqual(questions, []);
});

test("the Inspector lists the texts of the system, and a filter shows some of it by click, by key and from its menu", () => {
  const { keys, screen, clickOn } = display(makeRichSnapshot());
  keys("4");
  includes(screen(110, 40), "preamble", "available_skills", "rex_terminal");
  screen(134, 40);
  clickOn("Tools");
  includes(screen(134, 40), "codemode (only mode)");
  assert.doesNotMatch(screen(134, 40), /preamble|available_skills|rex_terminal section/);
  screen(40, 24);
  clickOn("More");
  includes(screen(40, 24), "Show only", "Compaction");
  clickOn("User");
  assert.match(screen(40, 24), /Add 中文/);
  assert.doesNotMatch(screen(40, 24), /Running|preamble/);
  keys("f");
  assert.match(screen(40, 24), /Running/);
  assert.doesNotMatch(screen(40, 24), /Add 中文/);
  keys("enter");
  includes(screen(40, 24), "Turn 2");
  keys("f");
  assert.match(screen(40, 24), /Thinking [^]*who +turns, context[^]*Running/, "a key of the list leads back to it");
});

test("the search keeps spaces in a phrase, Backspace removes a whole displayed character, and Escape ends it", () => {
  const { screen, keys, selected } = display(makeRichSnapshot());
  keys("4", "/", ..."Running", "space", ..."codemode", "👩", "\u200d", "💻");
  includes(screen(), "/ Running codemode👩‍💻▏", "Nothing like that.");
  keys("backspace");
  assert.ok(screen().isWellFormed());
  includes(screen(), "/ Running codemode▏");
  keys("e", "\u0301", "backspace", "enter");
  assert.match(selected(), /Running c/);
  keys("/", "🙂", "backspace");
  includes(screen(), "/ Running codemode▏");
  keys("q", "3");
  includes(screen(), "/ Running codemodeq3▏");
  keys("escape");
  assert.match(selected(), /Running c/, "cancelled, the search is as before");
  keys("escape");
  includes(screen(), "preamble");
});

test("a turn opens with what it cost, and its parts unfold by a tap and all together by a key", () => {
  const { keys, clickOn, screen, selected, questions } = display(makeRichSnapshot());
  keys("4", "up");
  assert.match(screen(134, 40), /Turn 2 · Assistant[^]*\$0\.128 · 84\.2 tok\/s · TTFT 1\.18s[^]*74k tokens/);
  includes(screen(134, 40), "rex-reminder", "Exact harness-injected context body", "Assistant Response");
  assert.deepEqual(questions.at(-1), { kind: "turn", entryId: "e-2" });
  assert.doesNotMatch(screen(134, 40), /Internal reasoning steps/);
  keys("enter");
  screen(134, 40);
  clickOn("▸ Thinking");
  includes(screen(134, 40), "Internal reasoning steps");
  clickOn("▾ Thinking");
  assert.doesNotMatch(screen(134, 40), /Internal reasoning steps/);
  keys("x");
  includes(screen(134, 40), "Internal reasoning steps");
  includes(screen(65, 22), "Turn 2 · Assistant", "Internal reasoning steps");
  keys("escape", "/", "w", "o", "r", "k", "enter");
  assert.match(selected(65, 22), /Running/);
});

test("long lines wrap, or are cut on demand for whoever looks for the shape of a text", () => {
  const snap = makeRichSnapshot();
  const content = `${"left ".repeat(60)}right\nsecond line`;
  const section = { kind: "assistant", title: "Reply", badge: null, tokens: 1, rawChars: 1, collapsedByDefault: false };
  const d = display(snap, {
    ask: (_question, receive) => receive({ ...snap.turns[1], sections: [{ ...section, content }] }),
  });
  d.keys("4", "up", "enter");
  assert.match(d.screen(60, 24), /left right[^]*second line/);
  d.keys("w");
  assert.doesNotMatch(d.screen(60, 24), /left right/);
  assert.match(d.screen(60, 24), /left left[^\n]*\n {2}second line/);
  d.clickOn("wrap lines");
  assert.match(d.screen(60, 24), /left right/);
});

test("the trajectory goes to the step one clicks, back to the latest, and opens what was said there", () => {
  const { keys, screen, click, clickOn, questions } = display(makeRichSnapshot());
  keys("5");
  includes(screen(110, 24), "3 of 3", "25k cached · 12k new", "! cache evicted");
  clickOn("←");
  includes(screen(110, 24), "2 of 3");
  // The columns begin at the ninth cell; every row of the chart takes the click.
  const axis = screen(110, 24)
    .split("\n")
    .findIndex((row) => /^ +0 /.test(row));
  click(9, axis - 1);
  includes(screen(110, 24), "1 of 3");
  keys("enter");
  screen(110, 24);
  assert.deepEqual(questions.at(-1), { kind: "turn", entryId: "e-2" });
  keys("escape", "end");
  includes(screen(110, 24), "3 of 3");
});

test("the chart paints as new only what was new, however little one row can show", () => {
  const snap = makeRichSnapshot();
  const step = (stepIndex, tokens) => ({
    ...snap.trajectory.points[0],
    stepIndex,
    entryId: "s-" + stepIndex,
    ...tokens,
  });
  const cached = Array.from({ length: 39 }, (_, i) =>
    step(i, { cacheRead: 400_000 + i * 5000, freshInput: 2, cacheWrite: 1000 }),
  );
  snap.trajectory.points = [...cached, step(39, { cacheRead: 0, freshInput: 600_000, cacheWrite: 0 })];
  snap.listTotals.points = 40;
  for (const [columns, rows] of [
    [40, 10],
    [100, 24],
    [120, 60],
  ]) {
    const { keys, screen } = display(snap);
    keys("5");
    const [above] = screen(columns, rows).split("▲");
    const chart = above.split("\n").filter((row) => /[▁-█░]/.test(row) && !row.includes("new"));
    const count = (sign) => chart.join("").split(sign).length - 1;
    const width = columns < 80 ? 1 : 2;
    assert.equal(count("█"), chart.length * width, `${columns}×${rows}: only the last step sent its prompt anew`);
    assert.ok(count("░") > 10 * chart.length, "the others came from the cache");
    assert.doesNotMatch(chart.join(""), /[▁-▇]/, "a thousand new tokens are too few to see");
  }
});

test("what happened on the way is a list of its own, the latest first, below the chart or a key away", () => {
  const { keys, screen, clickOn, selected } = display(makeRichSnapshot());
  keys("5");
  assert.match(
    screen(110, 45),
    /─ Events ─+ 1\/3 [^]*⇄ {2}Model switch[^]*◆ {2}Context compacted[^]*↻ {2}HTTP 429 retry/,
  );
  assert.doesNotMatch(screen(110, 20), /HTTP 429 retry/);
  clickOn("3 events");
  assert.match(selected(110, 20), /Model switch +claude-opus-5-5 → gemini/);
  keys("down", "down", "enter");
  assert.match(screen(110, 20), /at step 2[^]*Provider rate-limit attempt/);
  keys("escape", "escape");
  includes(screen(110, 20), "3 of 3");
});

test("Codemode shows a script and its calls on one time line, and what each of them was given and gave", () => {
  const { keys, screen, clickOn, questions } = display(makeRichSnapshot());
  keys("6");
  assert.match(screen(134, 45), /Scripts running[^]*2 tools · 1 model +2\.9× faster than one by one/);
  assert.match(screen(134, 45), /Script 1 +2\.40s +━+▸ +\$0\.014[^]*tools\.read +650ms +━+─+/);
  assert.match(screen(134, 45), /classify gemini-3\.8-flash +1\.62s +─+━+─* +\$0\.009/);
  assert.match(
    screen(134, 45),
    /─ Script 1 ─[^]*6\.85s of work[^]*await Promise\.all/,
    "the script itself is the first row",
  );
  clickOn("1.62s");
  assert.deepEqual(questions.at(-1), { kind: "codemode", callId: "cm-1", spanId: "cm-1/models.classify/1" });
  assert.match(screen(134, 45), /from 300ms to 1\.92s · google\/gemini-3\.8-flash · \$0\.009[^]*Arguments[^]*Result/);
  keys("escape");
  assert.match(screen(134, 45), /0 to 2\.40s/);
  keys("+");
  assert.match(screen(134, 45), /\d+ms to 1\.\d+s/, "zoomed, the time line begins at the selected call");
  keys("-");
  assert.match(screen(134, 45), /0 to 2\.40s/);
});

test("scripts without room are counted behind More at every width, and a menu begins at what is on show", () => {
  const snap = makeRichSnapshot();
  const [run] = snap.codemode.executions;
  snap.codemode.executions = Array.from({ length: 64 }, (_, i) => ({ ...run, callId: "run-" + i, status: "ok" }));
  Object.assign(snap.codemode, { firstRun: 436, totalExecutions: 500 });
  snap.listTotals.codemode = 500;
  const { keys, screen, click, selected } = display(snap);
  keys("6");
  for (let columns = 32; columns <= 180; columns += 4) {
    const bar = screen(columns, 24)
      .split("\n")
      .find((row) => /^ +Script +\d/.test(row));
    const shown = bar.match(/ \d{3}(?= )/g).length;
    assert.equal(shown + Number(/More (\d+) *$/.exec(bar)?.[1]), 64, `${columns}: ${bar}`);
  }
  keys("[", "[", "[", "s");
  assert.match(selected(60, 30), /^›\D+497 /);
  keys("escape", "4", "f", "f");
  const menu = (row) => click(screen(32, 24).split("\n")[row].indexOf("More"), row);
  menu(
    screen(32, 24)
      .split("\n")
      .findIndex((line) => /User.*More \d/.test(line)),
  );
  assert.match(selected(32, 24), /User/);
  keys("escape", "5");
  screen(32, 10);
  click(screen(32, 10).split("\n")[0].indexOf("More"), 0);
  assert.match(selected(32, 10), /Trajectory/);
});

test("help gives a reader back as it was, and q closes the whole dashboard", () => {
  let closed = false;
  const d = display(makeRichSnapshot(), { close: () => (closed = true) });
  d.keys("4", "up", "enter");
  const before = d.screen(58, 18);
  d.keys("?");
  assert.match(d.screen(), /Help/);
  d.keys("escape");
  assert.equal(d.screen(), before);
  d.keys("q");
  assert.equal(closed, true);
});

test("even before a first reply an HTTP event opens by tap", () => {
  const base = makeRichSnapshot();
  base.trajectory.points = [];
  base.listTotals.points = 0;
  const d = display(base);
  d.keys("5");
  d.screen(32, 10);
  d.clickOn("events");
  assert.match(d.screen(), /Events/);
});

test("the end of a long search and its cursor stay in sight", () => {
  const d = display(makeRichSnapshot());
  d.keys("4", "/", ..."检查记录".repeat(20), ..."final");
  assert.match(d.screen(32, 10), /final▏/);
});

test("a phone shows the end of the instructions even before there are steps or scripts", () => {
  const base = makeRichSnapshot();
  base.trajectory = { points: [], events: [] };
  base.listTotals = { ...base.listTotals, points: 0, events: 0, codemode: 0 };
  base.codemode = { ...base.codemode, executions: [], totalExecutions: 0, activeCount: 0 };
  const d = display(base);
  d.keys("5");
  const lines = () => d.screen(32, 10).replace(/\s+/g, " ");
  assert.match(lines(), /prompt of each request, and what of it was cached\./);
  d.keys("6");
  assert.match(lines(), /calls of a codemode script on one time line\./);
});
