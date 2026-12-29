import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Chrome } from "../../src/browser/chrome.ts";
import { PageReplies } from "../../src/browser/page-replies.ts";
import { documents } from "../support/documents.mjs";
import { at } from "../support/pages.mjs";

const BOARD = `<!doctype html><meta charset="utf-8"><style>body { font: 16px/1.7 sans-serif; margin: 28px; }</style>
<h1>Revenue</h1><h2>By region</h2><h2 hidden>Draft</h2><p id="a" tabindex="0">EMEA grew by 14 percent while the Americas stayed flat.</p>
<p id="b">Nobody expected that.</p><button id="go" style="width:200px;height:60px">Go</button>`;
const selected = (f) => f.inspect("String(getSelection())");
/** For what must not happen: the page has had the time for it. */
const pause = (f, ms = 60) => f.inspect(`new Promise((done) => setTimeout(done, ${ms}))`);
const opened = async (f, state) =>
  until(
    async () => (await f.replies()).open === state,
    () => `the page shows ${state || "nothing"}`,
  );

test("a selection opens the bar; its button takes a comment, and the passage goes out with its place", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  assert.equal((await f.replies()).open, "", "nothing is in the way before");
  await f.dragText(page, "grew by", "Americas");
  await opened(f, "bar");
  assert.deepEqual((await f.replies()).buttons.slice(0, 2), ["Reply⌃⇧R", "Ask aside⌃⇧Q"]);
  assert.equal(page.replies.open, true, "Escape belongs to the bar");
  await f.pressButton(page, "Reply");
  await opened(f, "field");
  assert.deepEqual(await f.colored(), ["grew by 14 percent while the Americas"], "still marked without its selection");
  await f.type(page, "Where is this from?");
  await f.key(page, "Enter");
  const [passage] = await f.said();
  assert.equal(passage.text, "grew by 14 percent while the Americas");
  assert.equal(passage.comment, "Where is this from?");
  assert.equal(passage.place, "", "it stands there once, so its words say where");
  await opened(f, "");
  assert.equal(page.replies.open, false);
  assert.equal(await f.inspect("String(getSelection())"), "");
  // Only what waits at the prompt stays marked.
  assert.deepEqual(await f.colored(), []);
});

test("even part of a word is quoted as copied, without rounding the selection", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "ew by", "Amer");
  await opened(f, "bar");
  await page.replies.act("reply");
  assert.deepEqual(await f.colored(), ["ew by 14 percent while the Amer"]);
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].text, "ew by 14 percent while the Amer");
});

test("Ask aside takes the passage at once; a click, another key or Escape closes the bar", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "board.html",
    BOARD + "<script>addEventListener('keydown', ({ key }) => (document.title += key))</script>",
  );
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await f.pressButton(page, "Ask aside");
  assert.equal((await f.said("aside"))[0].text, "Nobody expected that");
  for (const close of [
    () => f.click(page, "#go"),
    () => f.key(page, "Escape"),
    () =>
      page.controls.input({ kind: "key", event: "down", key: "x", code: "KeyX", keyCode: 88, text: "x", modifiers: 0 }),
  ]) {
    await f.dragText(page, "Nobody", "that");
    await opened(f, "bar");
    await close();
    await opened(f, "");
  }
  assert.equal(await f.inspect("document.title"), "x", "Escape was meant for the bar, the other key for the page");
  assert.deepEqual(
    f.log.filter(([name]) => name === "quote"),
    [],
  );
});

test("a shortcut answers to what is selected, also without the bar, and says when that is nothing", async (t) => {
  const f = documents(t);
  f.waiting.bar = { ...f.waiting.bar, shown: false };
  const page = await f.open("board.html", BOARD);
  assert.equal(await page.replies.act("reply"), false);
  await f.dragText(page, "Nobody", "that");
  await until(async () => (await f.inspect("String(getSelection())")) !== "", "the text is selected");
  assert.equal((await f.replies()).open, "", "the user has switched it off");
  await f.inspect("getSelection().selectAllChildren(document.querySelector('#b'))");
  assert.equal(await page.replies.act("reply"), true);
  await opened(f, "field");
  await f.key(page, "Escape");
  await opened(f, "");
  await f.inspect("getSelection().selectAllChildren(document.querySelector('#b'))");
  assert.equal(await page.replies.act("aside"), true);
  assert.equal((await f.said("aside"))[0].text, "Nobody expected that.");
});

test("a comment goes out however long it took, and once; one that cannot go out stays in its field with the reason", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  const write = async (words) => {
    await f.dragText(page, "Nobody", "that");
    await opened(f, "bar");
    await page.replies.act("reply");
    await opened(f, "field");
    await f.type(page, words);
  };
  const now = performance.now.bind(performance);
  await write("Who had?");
  const later = t.mock.method(performance, "now", () => now() + 60_000);
  assert.equal(await page.replies.act("aside"), true);
  assert.equal((await f.said("aside"))[0].comment, "Who had?", "the shortcut is the user's wish in itself");
  await opened(f, "");
  later.mock.restore();
  await write("And why?");
  const { heard } = PageReplies.prototype;
  const busy = t.mock.method(PageReplies.prototype, "heard", function (payload) {
    const slow = JSON.parse(payload).type === "reply" && t.mock.method(performance, "now", () => now() + 60_000);
    heard.call(this, payload);
    if (slow) slow.mock.restore();
  });
  await f.key(page, "Enter");
  assert.match((await f.said("notice"))[0], /nothing was sent/);
  busy.mock.restore();
  assert.equal((await f.replies()).open, "field");
  assert.deepEqual(await f.said("quote", 0), []);
  await Promise.all([f.key(page, "Enter"), f.key(page, "Enter")]);
  await opened(f, "");
  assert.deepEqual(
    (await f.said()).map(({ comment }) => comment),
    ["And why?"],
  );
});

test("the keyboard presses the button it is on: Enter on Cancel sends nothing", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  for (const [tabs, sent] of [
    [1, []],
    [2, ["Who had?"]],
  ]) {
    await f.dragText(page, "Nobody", "that");
    await opened(f, "bar");
    await page.replies.act("reply");
    await opened(f, "field");
    await f.type(page, "Who had?");
    for (let i = 0; i < tabs; i++) await f.key(page, "Tab", 9);
    await f.key(page, "Enter");
    // Cancel asks before it throws words away, as Escape does.
    if (tabs === 1) await f.key(page, "Enter");
    await opened(f, "");
    assert.deepEqual(
      (await f.said("quote", sent.length)).map(({ comment }) => comment),
      sent,
    );
  }
});

test("a page that stops every click and keeps the keyboard in its dialog has no say in the bar and the field", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "strict.html",
    `${BOARD}<script>
      globalThis.seen = [];
      for (const name of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "contextmenu"])
        addEventListener(name, (event) => { seen.push(event.target.localName); event.stopImmediatePropagation(); }, true);
      const keep = () => document.querySelector("#go").focus();
      document.addEventListener("focusin", ({ target }) => { if (target.id !== "go") keep(); }, true);
      document.querySelector("#go").addEventListener("blur", ({ relatedTarget }) => { if (relatedTarget) keep(); });
      keep();
    </script>`,
  );
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await f.pressButton(page, "Reply");
  await opened(f, "field");
  await f.type(page, "Who had?");
  await f.pressButton(page, "Save");
  assert.equal((await f.said())[0].comment, "Who had?");
  await opened(f, "");
  const seen = await f.evaluate("seen");
  assert.ok(seen.includes("p") && !seen.includes("pi-replies"), String(seen));
});

test("a page can neither answer by itself, nor see a comment, nor send something on the strength of its keys", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "board.html",
    BOARD +
      `<script>
      globalThis.seen = [];
      for (const name of ["keydown", "keyup", "beforeinput", "input"]) addEventListener(name, (event) => event.isTrusted && seen.push(name), true);
      globalThis.trySend = () => artifact.send("a wish nobody had");
      globalThis.attack = () => {
        getSelection().selectAllChildren(document.querySelector("#b"));
        for (const type of ["mousedown", "mouseup"]) dispatchEvent(new MouseEvent(type, { clientX: 300, clientY: 90, detail: 2, bubbles: true }));
        const host = document.querySelector("pi-replies");
        host?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }));
        return [typeof globalThis.__piReplies, typeof globalThis.piReplies, String(host?.shadowRoot)];
      };
    </script>`,
  );
  assert.deepEqual(await f.evaluate("attack()"), ["undefined", "undefined", "undefined"]);
  page.replies.heard(JSON.stringify({ type: "reply", value: { text: "x" } }));
  assert.deepEqual(await f.said("quote", 0), [], "nobody has touched the page yet");
  await f.dragText(page, "grew by", "Americas");
  await opened(f, "bar");
  await page.replies.act("reply");
  await opened(f, "field");
  // The press on its text counted for the page, once.
  await f.evaluate("trySend()");
  await f.said("send");
  f.log.length = 0;
  await f.type(page, "Why?");
  await f.type(page, " Really?");
  assert.deepEqual(await f.evaluate("attack()"), ["undefined", "undefined", "null"], "the bar is closed to the page");
  await f.evaluate("trySend()");
  assert.deepEqual(
    f.log.filter(([name]) => name === "send" || name === "quote"),
    [],
  );
  assert.deepEqual(await f.evaluate("seen"), [], "what is typed there is not the page's business");
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].comment, "Why? Really?");
});

test("a page can neither change nor read a comment, nor have the words that are typed for it", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "greedy.html",
    `${BOARD}<input id="search"><script>
      globalThis.heard = "";
      for (const name of ["selectionchange", "keydown", "input", "compositionupdate", "copy", "message"])
        addEventListener(name, (event) => { heard += [event.data, event.key, getSelection()].join(); }, true);
      globalThis.meddle = () => ["insertText", "selectAll", "copy", "delete"].map((name) => document.execCommand(name, false, "Nobody wrote this."));
    </script>`,
  );
  await f.dragText(page, "grew by", "Americas");
  await opened(f, "bar");
  await page.replies.act("reply");
  await opened(f, "field");
  await f.type(page, "Why so");
  await f.compose("kuai");
  await f.evaluate("meddle()");
  // As a page does that draws itself anew every so often and puts the cursor into its search.
  await f.evaluate("setInterval(() => document.querySelector('#search').focus(), 5)");
  await pause(f);
  for (const letter of " fast?") {
    await f.type(page, letter);
    await pause(f, 8);
  }
  await f.evaluate("document.querySelector('pi-replies').remove()");
  await until(async () => (await f.replies()).open === "field", "a comment that is thrown out comes back");
  await f.type(page, " Really?");
  assert.doesNotMatch(await f.evaluate("heard"), /Why|kuai|fast/);
  assert.deepEqual(await f.evaluate("[document.querySelector('#search').value, frames.length]"), ["", 0]);
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].comment, "Why sokuai fast? Really?");
});

test("what a page opens later, or says about popovers, neither covers the bar nor changes it", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "layers.html",
    `<!doctype html><style>[popover] { width: 300px; padding: 30px; opacity: 0.2; transform: scale(0.5); } ::backdrop { background: #000; }</style>
    <p>Words of the page.</p><div id="note" popover="manual"><p>Words of a note.</p></div>
    <div id="part"><p>Words of a part.</p></div>`,
  );
  await f.dragText(page, "Words", "page");
  await opened(f, "bar");
  const look = `(() => { const { height, opacity, width } = getComputedStyle(document.querySelector("pi-replies"));
    return [width, height, opacity, getComputedStyle(document.querySelector("pi-replies"), "::backdrop").display]; })()`;
  assert.deepEqual(await f.inspect(look), ["800px", "600px", "1", "none"]);
  for (const [open, to] of [
    ["document.querySelector('#note').showPopover()", "note"],
    ["document.querySelector('#note').hidePopover(), document.querySelector('#part').requestFullscreen()", "part"],
  ]) {
    await f.key(page, "Escape");
    await opened(f, "");
    await f.evaluate(`(async () => { await (${open}); })()`);
    await f.dragText(page, "Words", to, `#${to}`);
    await opened(f, "bar");
    await f.pressButton(page, "Reply");
    await opened(f, "field");
    await f.type(page, "Which?");
    await f.pressButton(page, "Save");
    await opened(f, "");
  }
  assert.deepEqual(
    (await f.said("quote", 2)).map(({ comment, text }) => [comment, text]),
    [
      ["Which?", "Words of a note"],
      ["Which?", "Words of a part"],
    ],
  );
});

test("a drag that selects nothing gets no bar for what was selected before", async (t) => {
  const f = documents(t);
  const knob = '<div id="knob" onmousedown="event.preventDefault()" style="width:200px;height:40px"></div>';
  const page = await f.open("board.html", BOARD + knob);
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await f.key(page, "Escape");
  await opened(f, "");
  assert.equal(await selected(f), "Nobody expected that");
  const place = `(({ left, top }) => [left + 20, top + 20])(document.querySelector("#knob").getBoundingClientRect())`;
  const [x, y] = await f.evaluate(place);
  await f.drag(page, [x, y], [x + 130, y]);
  await pause(f);
  assert.equal(page.replies.open, false);
});

test("a frame that comes into the page has no part in the comment that is being written there", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "grew by", "Americas");
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.type(page, "Why?");
  await f.inspect(`new Promise((done) => {
    const frame = Object.assign(document.createElement("iframe"), { srcdoc: "<p>Words of a frame.</p>", onload: done });
    document.body.append(frame);
  })`);
  await pause(f);
  assert.equal((await f.replies()).open, "field");
  await f.key(page, "Enter");
  await opened(f, "");
  assert.equal(await f.inspect("document.activeElement.id"), "a", "the keyboard goes back to where it was before");
});

test("the chat has a copy of what is being written, and gets it when the page closes with it", async (t) => {
  const [copies, taken] = [[], []];
  const none = () => undefined;
  const f = documents(t, {
    events: () => ({
      ...Object.fromEntries(["send", "copy", "open", "question", "caret", "notice"].map((name) => [name, none])),
      marks: () => ({ marks: [{ id: 4, comment: "Who?", text: "Nobody expected that." }], bar: { shown: true } }),
      quote: ({ comment, id }) => taken.push([id, comment]) > 0,
      writing: (draft) => copies.push(draft?.comment),
    }),
  });
  const write = async (words) => {
    const page = await f.open("board.html", BOARD);
    await f.pressButton(page, "#4");
    await opened(f, "field");
    await f.type(page, words);
    await f.replies();
    return page;
  };
  const page = await write(" Really?");
  assert.deepEqual(copies.splice(0), ["Who? Really?"]);
  await f.key(page, "Escape");
  await f.key(page, "Escape");
  await opened(f, "");
  assert.deepEqual(copies.splice(0), [undefined], "discarded, it is nowhere any more");
  await page.close();
  assert.deepEqual([copies, taken], [[], []]);
  await (await write(" When?")).close();
  assert.deepEqual([copies, taken], [["Who? When?", undefined], [[4, "Who? When?"]]]);
});

test("Enter that chooses a word of an input method does not send the comment", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.compose("shuju");
  await f.key(page, "Enter");
  await pause(f);
  assert.deepEqual(await f.said("quote", 0), []);
  await f.type(page, "数据");
  await f.key(page, "Enter");
  assert.match((await f.said())[0].comment, /数据$/);
});

test("the page gets the keyboard back from a comment, and the user the bar when the page threw it out", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "grew by", "Americas");
  await opened(f, "bar");
  await f.pressButton(page, "Reply");
  await opened(f, "field");
  await f.key(page, "Escape");
  await opened(f, "");
  assert.equal(await f.inspect("document.activeElement.id"), "a");
  await f.inspect("document.querySelector('pi-replies').remove()");
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
});

test("a page waits for a passage that is still to come, until the user goes somewhere or much time has passed", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  const comes = (words) => f.inspect(`document.body.append(${JSON.stringify(words)})`);
  await page.replies.reveal({ text: "The first words." });
  await comes("The first words.");
  await until(async () => (await selected(f)) === "The first words.", "the page went there");
  await page.replies.reveal({ text: "Some others." });
  await page.controls.wheel({ x: 300, y: 300, modifiers: 0 }, 0, 9);
  await comes("Some others.");
  await pause(f, 250);
  assert.equal(await selected(f), "The first words.");
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + 20_000);
  writeFileSync(page.file, `${BOARD} Some others.`);
  await page.refresh();
  await pause(f, 250);
  assert.equal(await selected(f), "");
});

test("a comment survives a change of the file, at its passage if that is still there", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.type(page, "Who had");
  for (const [change, still] of [
    [BOARD.replace("<h2>", "<p>Something new above, before everything else.</p><h2>"), ["Nobody expected that"]],
    ["<!doctype html><p>All of it is different now.", []],
  ]) {
    writeFileSync(page.file, change);
    await page.refresh();
    await opened(f, "field");
    await until(
      async () => JSON.stringify(await f.colored()) === JSON.stringify(still),
      "it is marked where it stands",
    );
  }
  await f.type(page, " expected it?");
  await f.key(page, "Enter");
  const [passage] = await f.said();
  assert.deepEqual([passage.text, passage.comment], ["Nobody expected that", "Who had expected it?"]);
  await page.load();
  assert.equal((await f.replies()).open, "", "a comment that is written does not come back");
});

test("the bar goes out of view with its passage, while a comment stays where it can be written", async (t) => {
  const f = documents(t);
  const page = await f.open("long.html", BOARD + "<p>More.</p>".repeat(80));
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  const wheel = (distance) => page.controls.wheel(at(300, 300), 0, distance);
  await wheel(900);
  await opened(f, "");
  await wheel(-900);
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.type(page, "Still ");
  await wheel(900);
  await until(async () => (await f.inspect("scrollY")) > 500, "the page is scrolled");
  await f.type(page, "here?");
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].comment, "Still here?");
});

test("what waits at the prompt is marked with its number, follows a change of the page, and goes with its chip", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  for (const [from, to] of [
    ["EMEA", "14 percent"],
    ["Nobody", "that"],
  ]) {
    await f.dragText(page, from, to);
    await opened(f, "bar");
    await page.replies.act("reply");
    await f.key(page, "Enter");
    await opened(f, "");
  }
  const passages = await f.said("quote", 2);
  f.waiting.marks = passages.map(({ anchor, text }, index) => ({ id: index + 1, anchor, text }));
  await page.replies.refresh();
  assert.deepEqual(await f.colored(), ["EMEA grew by 14 percent", "Nobody expected that"]);
  assert.deepEqual((await f.replies()).numbers, ["#1", "#2"]);
  await f.inspect("document.querySelector('#a').before('A paragraph in front of it, 42 of them.')");
  await f.inspect("document.querySelector('#b').remove()");
  await until(async () => (await f.replies()).numbers.join() === "#1", "the second passage is gone from the page");
  assert.deepEqual(await f.colored(), ["EMEA grew by 14 percent"]);
  f.waiting.marks = [];
  await page.replies.refresh();
  assert.deepEqual([await f.colored(), (await f.replies()).numbers], [[], []]);
});

test("a passage that stands twice by now stays marked at its own place, and at neither once that has changed", async (t) => {
  const f = documents(t);
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.key(page, "Enter");
  const [{ anchor, text }] = await f.said();
  f.waiting.marks = [{ id: 1, anchor, text }];
  await page.replies.refresh();
  assert.deepEqual(await f.colored(), ["Nobody expected that"]);
  const readings = "globalThis.drawn = new Promise((done) => setTimeout(done, 250))";
  await f.inspect(`document.querySelector('#a').before('Nobody expected that, and once more. '); ${readings}`);
  await f.inspect("globalThis.drawn");
  assert.deepEqual(await f.colored(), ["Nobody expected that"]);
  assert.equal(await f.inspect('[...CSS.highlights.get("pi-reply")][0].startContainer.parentElement.id'), "b");
  await f.inspect("document.querySelector('#b').textContent = 'Everybody expected that.'");
  await until(async () => (await f.colored()).length === 0, "the other one is not taken for it");
});

test("a long passage whose beginning or end has changed is not marked any more", async (t) => {
  const f = documents(t);
  const words = "Monday was slow, and so was the rest of a week that nobody will remember for its Sunday";
  const page = await f.open("week.html", `<!doctype html><p>${words}</p>`);
  await f.dragText(page, "Monday", "Sunday");
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.key(page, "Enter");
  const [{ anchor, text }] = await f.said();
  f.waiting.marks = [{ id: 1, anchor, text }];
  await page.replies.refresh();
  for (const [other, marked] of [
    [words, 1],
    [words.replace("Monday", "Friday"), 0],
    [words, 1],
    [words.replace("Sunday", "Monday"), 0],
  ]) {
    await f.inspect(`document.querySelector("p").textContent = ${JSON.stringify(other)}`);
    await until(async () => (await f.colored()).length === marked, other);
  }
});

test("all marks of a page are found in one reading of it", async (t) => {
  const f = documents(t);
  const topics = Array.from({ length: 200 }, (_, i) => `<p>Topic ${i} of the page.</p>`).join("");
  const page = await f.open("topics.html", `<!doctype html>${topics}`);
  await f.inspect(`(() => {
    const native = document.createTreeWalker;
    globalThis.readings = 0;
    document.createTreeWalker = function (...args) { globalThis.readings++; return native.apply(this, args); };
  })()`);
  f.waiting.marks = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, text: `Topic ${i + 20} of the page.` }));
  await page.replies.refresh();
  assert.equal((await f.colored()).length, 12);
  assert.equal(await f.inspect("globalThis.readings"), 1);
});

test("in a window of its own the browser's keys count as the user's, however long the comment took", async (t) => {
  const launch = Chrome.launch;
  t.mock.method(Chrome, "launch", (options) => launch({ ...options, window: false }));
  const f = documents(t, { window: true, online: () => false });
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await f.pressButton(page, "Reply");
  await opened(f, "field");
  // Nothing of the window's input comes through here, so it is as if nobody had touched it for long.
  t.mock.method(performance, "now", () => Number.MAX_SAFE_INTEGER);
  await f.type(page, "Who?");
  await f.key(page, "x", 88);
  await f.evaluate("artifact.send('a wish nobody had')");
  await pause(f);
  assert.deepEqual(await f.said("send", 0), [], "a key that is meant for the comment gives the page no leave");
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].comment, "Who?");
});

test("the passage crosses once; typing sends only the comment and an oversized draft stays editable", async (t) => {
  const heard = PageReplies.prototype.heard;
  const reports = [];
  t.mock.method(PageReplies.prototype, "heard", function (payload) {
    reports.push(JSON.parse(payload));
    return heard.call(this, payload);
  });
  const f = documents(t);
  const p = await f.open("article.md", "Selected question. " + "Prices changed. ".repeat(1000));
  await f.dragText(p, "Selected");
  await opened(f, "bar");
  await p.replies.act("reply");
  await opened(f, "field");
  for (const c of "Why?") await f.type(p, c);
  await until(() => reports.some((r) => r.type === "draft" && r.value === "Why?"), "the comment crossed");
  assert.equal(reports.filter((r) => r.type === "snapshot").length, 1);
  assert.deepEqual(
    reports.filter((r) => r.type === "draft").map((r) => r.value),
    ["", "W", "Wh", "Why", "Why?"],
  );
  await f.type(p, "界".repeat(44_000));
  assert.match((await f.replies()).note, /128 KiB.*closing/);
  await f.key(p, "Enter");
  await f.said("notice");
  assert.equal((await f.replies()).open, "field");
  assert.deepEqual(await f.said("quote", 0), []);
});

test("a visible separator is part of the passage, including when the page changes", async (t) => {
  const f = documents(t);
  const p = await f.open("values.html", "<p>Numbers: 10 20.</p>");
  await f.dragText(p, "10", "20");
  await opened(f, "bar");
  await p.replies.act("reply");
  await f.key(p, "Enter");
  const [q] = await f.said();
  assert.equal(q.text, "10 20");
  f.waiting.marks = [{ id: 1, ...q }];
  await p.replies.refresh();
  assert.deepEqual(await f.colored(), ["10 20"]);
  await f.inspect("document.querySelector('p').textContent='Numbers: 1020.'");
  await until(async () => !(await f.colored()).length, "the separator is gone");
});
