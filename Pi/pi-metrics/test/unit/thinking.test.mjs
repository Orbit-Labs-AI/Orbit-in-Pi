import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { cellWidth } from "../../src/kit/layout/cells.ts";
import { ThinkingIndicator } from "../../src/thinking/thinking-indicator.ts";

/** A clock and a Pi working indicator that records what it is told; `shown()` is its text, undefined for Pi's own. */
function stage(t, { words = [], model = { reasoning: true }, thinkingLevel = "high", mode = "tui" } = {}) {
  let now = 0,
    enabled = true,
    glyph,
    message,
    stale = false;
  const timers = new Set(),
    frames = [];
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setInterval", (run, every) => {
    const timer = { run, every, next: now + every, unref: () => timer };
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, "clearInterval", (timer) => {
    timers.delete(timer);
  });
  const ui = {
    theme: {
      fg: (color, text) => `<${color}>${text}</>`,
      getThinkingBorderColor: (level) => (text) =>
        `\x1b[35m${text}\x1b[39m` + (level === thinkingLevel ? "" : "wrong level"),
    },
    setWorkingIndicator(options) {
      glyph = options?.frames[0];
      assert.ok(!options || options.frames.length === 1);
    },
    setWorkingMessage(text) {
      message = text;
      frames.push([glyph, text]);
    },
  };
  const ctx = {
    mode,
    model,
    thinkingLevel,
    get ui() {
      if (stale) throw new Error("This extension ctx is stale after session replacement or reload.");
      return ui;
    },
  };
  const indicator = new ThinkingIndicator({ enabled: () => enabled, words: () => words });
  const plain = (text) => (text === undefined ? undefined : stripVTControlCharacters(text).replace(/<\/?\w*>/g, ""));
  return {
    ctx,
    indicator,
    timers,
    frames,
    plain,
    glyph: () => plain(glyph),
    shown: () => plain(message),
    at(ms) {
      for (;;) {
        const [due] = [...timers].filter((timer) => timer.next <= ms).sort((a, b) => a.next - b.next);
        if (!due) break;
        now = due.next;
        due.next += due.every;
        due.run();
      }
      now = ms;
    },
    update(type, delta) {
      indicator.replyUpdated({ type, delta }, ctx);
    },
    tool(toolCallId, status, type = "tool_call_update") {
      indicator.providerEvent({ type, toolCallId, status }, ctx);
    },
    set enabled(value) {
      enabled = value;
    },
    set stale(value) {
      stale = value;
    },
  };
}

// Synthetic streams. The indicator stays for one second after the first text or tool call.
const REPLIES = {
  "empty deltas and a final thinking summary before a tool call": {
    ends: 4000,
    events: [
      [500, "thinking_start"],
      [1000, "thinking_delta", ""],
      [2000, "thinking_delta", ""],
      [3000, "thinking_delta", "Check the map."],
      [3000, "thinking_end"],
      [3000, "toolcall_start"],
      [3000, "toolcall_delta", "{}"],
      [3000, "toolcall_end"],
    ],
  },
  "a direct answer without thinking": {
    ends: 2000,
    events: [
      [1000, "text_start"],
      [1000, "text_delta", "North "],
      [1100, "text_end"],
    ],
  },
  "the thinking block closes after the tool call starts": {
    ends: 5000,
    events: [
      [500, "thinking_start"],
      [500, "thinking_delta", "Find"],
      [3500, "thinking_delta", " the gate."],
      [4000, "toolcall_start"],
      [4500, "thinking_end"],
      [4500, "toolcall_end"],
    ],
  },
  "two minutes of silence before the first thought": {
    ends: 126_000,
    events: [
      [120_000, "thinking_start"],
      [124_000, "thinking_delta", "Compare the paths."],
      [125_000, "thinking_end"],
      [125_000, "text_start"],
      [125_000, "text_delta", "East"],
    ],
  },
  "a blank thought, then the answer": {
    ends: 7000,
    events: [
      [2000, "thinking_start"],
      [6000, "thinking_delta", "\n\n"],
      [6000, "thinking_end"],
      [6000, "text_start"],
      [6000, "text_delta", "\n"],
      [6000, "text_delta", "West"],
    ],
  },
};
for (const [name, { ends, events }] of Object.entries(REPLIES)) {
  test(`thinking shows from the request to the first output · ${name}`, (t) => {
    const s = stage(t);
    s.indicator.requestStarted(s.ctx);
    for (const [ms, type, delta] of events) {
      s.at(ms);
      assert.ok(s.shown(), `${ms} ms, before ${type}`);
      s.update(type, delta);
    }
    s.at(ends - 121);
    assert.ok(s.shown(), "it stays for a second");
    s.at(ends + 121);
    assert.equal(s.shown(), undefined, "then Pi's own indicator is back");
    assert.equal(s.glyph(), undefined);
    assert.equal(s.timers.size, 0);
  });
}

test("without reasoning only thinking the model really sends shows, and more thinking within a reply shows again", (t) => {
  for (const options of [{ model: { reasoning: false } }, { model: null }, { thinkingLevel: "off" }]) {
    const s = stage(t, options);
    s.indicator.requestStarted(s.ctx);
    s.at(60_000);
    s.update("thinking_delta", "");
    s.update("text_delta", "Hi");
    assert.equal(s.frames.length, 0);
    s.update("thinking_start");
    assert.ok(s.shown(), "a local model whose entry does not say that it reasons");
    s.update("text_delta", " there");
    s.at(61_200);
    assert.equal(s.shown(), undefined);
    t.mock.restoreAll();
  }
});

test("tools Antigravity runs by itself inside a request are not thinking", (t) => {
  const s = stage(t);
  s.indicator.requestStarted(s.ctx);
  s.at(7000);
  s.update("thinking_delta", "Look at the files.");
  s.tool("a", "in_progress", "tool_call");
  s.tool("b", "pending", "tool_call");
  s.at(8200);
  assert.equal(s.shown(), undefined);
  s.tool("a", "completed");
  assert.equal(s.shown(), undefined, "another one still runs");
  s.tool("b", "failed");
  assert.ok(s.shown(), "the model goes on with what the tools returned");
  s.tool("earlier", "completed");
  s.indicator.providerEvent({ type: "usage_update", used: 5 }, s.ctx);
  assert.ok(s.shown());
});

test("the words change every five seconds and with the length of the thinking, and start over after a tool", (t) => {
  t.mock.method(Math, "random", () => 0);
  const s = stage(t);
  s.indicator.requestStarted(s.ctx);
  const seen = [];
  for (let ms = 100; ms < 60_000; ms += 5_040) {
    s.at(ms);
    seen.push(s.shown());
  }
  assert.deepEqual(
    [seen[0], seen[1], seen[2], seen[9]],
    ["Thinking…", "Pondering…", "Still thinking…", "Deep in thought…"],
  );
  assert.equal(new Set(seen).size, seen.length, "none comes twice");
  s.update("toolcall_start");
  s.indicator.rest();
  s.at(60_500);
  s.indicator.requestStarted(s.ctx);
  assert.equal(
    s.shown(),
    "Thinking…",
    "a new request within the second does not go on with the long thought before it",
  );
  const before = s.shown();
  s.update("toolcall_start");
  s.at(60_900);
  s.indicator.requestStarted(s.ctx);
  assert.equal(s.shown(), before, "and quick calls do not change the word early");
});

test("the user's own words replace the built-in ones, every one before one repeats", (t) => {
  const s = stage(t, { words: ["琢磨中", "推敲中...", "hmm…"] });
  s.indicator.requestStarted(s.ctx);
  const seen = [];
  for (let ms = 100; ms < 30_000; ms += 5_040) {
    s.at(ms);
    seen.push(s.shown());
  }
  const each = ["hmm…", "推敲中…", "琢磨中…"];
  assert.deepEqual([seen.slice(0, 3).toSorted(), seen.slice(3, 6).toSorted()], [each, each]);
  assert.notEqual(seen[2], seen[3]);
  t.mock.restoreAll();
  const single = stage(t, { words: ["思考中"] });
  single.indicator.requestStarted(single.ctx);
  single.at(12_000);
  assert.equal(single.shown(), "思考中…");
});

test("the glyph pulses and a light runs once across each word, letter by letter, without changing the text", (t) => {
  const family = "👩‍👩‍👧";
  const s = stage(t, { words: [`ab${family}`] });
  s.indicator.requestStarted(s.ctx);
  s.at(14 * 120);
  assert.equal(
    s.frames
      .slice(0, 14)
      .map(([glyph]) => s.plain(glyph))
      .join(""),
    "···✢✳✶✻✽✽✽✻✶✳✢",
  );
  assert.equal(s.plain(s.frames[14][0]), "·", "and again");
  assert.deepEqual(
    s.frames.slice(0, 9).map(([, text]) => /<text>(.*?)<\/>/.exec(text)?.[1] ?? ""),
    ["", "…", `${family}…`, `b${family}…`, `ab${family}`, "ab", "a", "", ""],
  );
  for (const [glyph, text] of s.frames) {
    assert.equal(s.plain(text), `ab${family}…`);
    assert.match(glyph, /^\x1b\[35m.\x1b\[39m$/, "in the colour of the thinking level");
  }
});

test("it hands the indicator back when stopped, switched off or left with a replaced session, and shows only in the TUI", (t) => {
  const s = stage(t);
  s.indicator.requestStarted(s.ctx);
  assert.ok(s.shown());
  s.indicator.stop();
  assert.equal(s.shown(), undefined);
  assert.equal(s.timers.size, 0);
  const calls = s.frames.length;
  s.indicator.stop();
  assert.equal(s.frames.length, calls, "another extension's indicator is left alone while ours is not up");
  s.enabled = false;
  s.indicator.requestStarted(s.ctx);
  s.update("thinking_start");
  assert.equal(s.timers.size, 0);
  s.enabled = true;
  s.update("thinking_start");
  assert.equal(s.timers.size, 1);
  s.stale = true;
  s.at(500);
  assert.equal(s.timers.size, 0, "a timer that outlives its session must not throw, which would end Pi");
  t.mock.restoreAll();
  for (const mode of ["rpc", "json", "print"]) {
    const other = stage(t, { mode });
    other.indicator.requestStarted(other.ctx);
    other.update("thinking_delta", "x");
    assert.equal(other.timers.size, 0, mode);
    t.mock.restoreAll();
  }
});

test("a word fits beside Pi's spinner and keeps its graphemes when a phone turns", (t) => {
  const word = "推敲👩‍💻".repeat(11);
  const original = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: 32, writable: true, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(process.stdout, "columns", original);
    else delete process.stdout.columns;
  });
  const s = stage(t, { words: [word] });
  s.indicator.requestStarted(s.ctx);
  assert.ok(cellWidth(s.shown()) <= 28);
  assert.match(s.shown(), /^(?:推敲👩‍💻)*(?:推敲?)?…$/u);
  process.stdout.columns = 112;
  s.at(180);
  assert.equal(s.shown(), word + "…");
});
