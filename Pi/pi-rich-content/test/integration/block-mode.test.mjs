import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PagePointer } from "../../src/viewer/page-pointer.ts";
import { documents } from "../support/documents.mjs";
import { at, cell } from "../support/pages.mjs";
import { picking } from "../support/picking.mjs";

const FENCE = "`".repeat(3);
const NOTES = `# Notes

Intro words.

## Rates

The **first** paragraph.

| Name | Rate |
|---|---:|
| Pi | 42 |
| Rex | 7 |

- First point
- Second point

${FENCE}js
const first = 1;
const second = 2;
${FENCE}

$$x^2$$

## End

The end.
`;
const passagesOf = ({ passages }) => passages.map(({ source: { place }, text }) => [place, text]);

test("several blocks are chosen with clicks and a drag, and one comment is about all of them", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  assert.equal(await page.replies.select(), true);
  assert.equal(await picker.count(), "Click a block, or drag over several");
  await picker.hover("tbody tr:nth-child(2) td:nth-child(2)");
  assert.equal(await picker.name(), "Rates · cell “Rate” of “Rex”");
  await picker.press("tbody tr:nth-child(2) td:nth-child(2)");
  await picker.press(".equation");
  await picker.press("li:nth-child(2)");
  assert.equal(await picker.count(), 3);
  await picker.press("li:nth-child(2)");
  assert.equal(await picker.count(), 2, "a second click takes it back");
  await picker.drag("li:nth-child(1)", ".code-block");
  assert.equal(await picker.count(), 4, "a list and the code behind it");
  assert.equal((await picker.frames()).length, 3);
  const reply = await picker.reply("Do these agree?");
  assert.equal(reply.comment, "Do these agree?");
  assert.deepEqual(passagesOf(reply), [
    ["cell “Rate” of “Rex” under “Rates”", "7"],
    ["formula under “Rates”", "$$x^2$$"],
    ["2 blocks under “Rates”", "First point\nSecond point\nconst first = 1;\nconst second = 2;"],
  ]);
  await until(
    async () => (await picker.count()) === "Click a block, or drag over several",
    "nothing is chosen any more",
  );
  assert.equal(page.replies.selecting, true, "and one can choose for the next comment");
  assert.equal(f.log.filter(([name]) => name === "copy").length, 0, "nothing was copied unasked");
});

test("a heading stands for its section, and the keys lead out of a block, into it and beside it", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.hover("h2");
  assert.equal(await picker.name(), "Notes · section “Rates”");
  const names = [];
  const inside = ["ArrowRight", "ArrowDown", "ArrowDown", "ArrowRight", "ArrowDown", "ArrowRight", "ArrowRight"];
  for (const key of [...inside, "ArrowUp"]) {
    await picker.key(key);
    names.push(await picker.name());
  }
  await picker.key("ArrowDown");
  assert.deepEqual(names, [
    "Notes · heading “Rates”",
    "Rates · paragraph",
    "Rates · table",
    "Rates · row “Name”",
    "Rates · row “Pi”",
    "Rates · cell “Name”",
    "Rates · cell “Rate” of “Pi”",
    "Rates · column title",
  ]);
  names.length = 0;
  for (const key of ["ArrowDown", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft"]) {
    await picker.key(key);
    names.push(await picker.name());
  }
  assert.deepEqual(names, [
    "Rates · cell “Rate” of “Rex”",
    "Rates · cell “Name”",
    "Rates · row “Rex”",
    "Rates · table",
    "Notes · section “Rates”",
    "section “Notes”",
  ]);
  await picker.keys("ArrowRight", "ArrowRight", " ");
  assert.equal(await picker.name(), "✓ Rates · table", "back inside the way one came");
  await picker.key("ArrowDown", 8);
  assert.equal(await picker.count(), 2, "Shift extends");
  await f.key(page, "Enter");
  await until(async () => (await f.replies()).open === "field", "Enter opens the comment");
  await f.key(page, "Escape");
  await until(async () => (await f.replies()).open === "", "the first Escape closes it");
  assert.equal(await picker.count(), 2);
  await f.key(page, "Escape");
  await until(() => !page.replies.selecting, "the second one ends the mode");
  assert.equal(page.holdsEscape, false);
  await page.replies.select();
  assert.equal(await picker.count(), 2, "what was chosen is still there");
});

test("a page hears nothing while its blocks are chosen, and everything as before afterwards", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "form.html",
    `<!doctype html><title>quiet</title><body style="font:16px sans-serif"><script>
      const heard = globalThis.heard = [];
      for (const type of "pointerdown pointerup mousedown mouseup click dblclick mousemove pointermove mouseover keydown keyup keypress input beforeinput submit focusin".split(" "))
        addEventListener(type, (event) => { heard.push(type); if (type === "click") event.stopImmediatePropagation(); }, true);
    </script>
    <p>One <a href="https://example.org/">link</a> here.</p>
    <form action="/sent"><input name="who" value="Ann" aria-label="Name"><button>Send it</button>
      <label>Year <select><option>2025<option selected>2026</select></label></form>
    <details><summary>More</summary><p>Hidden words</p></details>
    <iframe srcdoc="<button onclick='parent.heard.push(1)'>inside</button>" title="Map" style="width:300px;height:80px"></iframe>`,
  );
  const picker = picking(f, page);
  await page.replies.select();
  await f.evaluate("heard.length = 0");
  for (const [selector, name] of [
    ["a", "✓ paragraph"],
    ["button", "✓ button “Send it”"],
    ["input", "✓ field “Name”"],
    ["select", "✓ field “Year”"],
    ["summary", "✓ section “More”"],
    ["iframe", "✓ frame “Map”"],
  ]) {
    await picker.press(selector);
    assert.equal(await picker.name(), name);
  }
  await f.type(page, "typed");
  await picker.keys("x", "ArrowDown", "ArrowUp");
  assert.deepEqual(
    await f.evaluate(
      "[heard, location.pathname, document.querySelector('details').open, document.querySelector('input').value]",
    ),
    [[], "/form.html", false, "Ann"],
  );
  assert.deepEqual(f.log, [], "and nothing leaves the page");
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["paragraph", "One link here."],
    ["button “Send it”", "Send it"],
    ["field “Name”", "Ann"],
    ["field “Year”", "2026"],
    ["section “More”", "More"],
    ["frame “Map”", "[frame “Map”]"],
  ]);
  await page.replies.select(false);
  assert.equal(await picker.count(), undefined);
  await f.evaluate("heard.length = 0");
  await picker.press("summary");
  assert.equal(await f.evaluate("document.querySelector('details').open || heard.includes('click')"), true);
});

test("Alt and a click choose a block at once, and leave a link and a button to the page", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "alt.html",
    `<!doctype html><p id="one">First</p><p id="two">Second</p><button onclick="document.title = 'pressed'">Go</button>
    <script>addEventListener("mousedown", () => (document.title = "down"))</script>`,
  );
  const picker = picking(f, page);
  await picker.press("button", undefined, 1);
  assert.equal(await f.evaluate("document.title"), "pressed");
  assert.equal(page.replies.selecting, false);
  await f.evaluate("document.title = ''");
  await picker.press("#two", undefined, 1);
  assert.equal(await f.evaluate("document.title"), "");
  assert.equal(page.replies.selecting, true);
  await picker.press("#one");
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["paragraph", "Second"],
    ["paragraph", "First"],
  ]);
});

test("text that was dragged over is the first of several with Select, and is taken back with a click", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await f.dragText(page, "first", "paragraph");
  await until(async () => (await f.replies()).open === "bar", "the bar");
  assert.deepEqual(
    (await f.replies()).buttons.map((label) => label.replace(/⌃.*/, "")),
    ["Reply", "Ask aside", "Select"],
  );
  await f.pressButton(page, "Select");
  await until(async () => (await picker.count()) === 1, "it is chosen");
  await picker.press(".equation");
  assert.deepEqual(passagesOf(await picker.reply()), [
    [undefined, "first paragraph"],
    ["formula under “Rates”", "$$x^2$$"],
  ]);
  assert.equal(await page.replies.select(), false);
  await f.dragText(page, "first", "paragraph");
  await until(async () => (await f.replies()).open === "bar", "the bar");
  assert.equal(await page.replies.select(), true, "the shortcut does the same");
  await until(async () => (await picker.count()) === 1, "it is chosen");
  await picker.press("article p strong");
  assert.equal(await picker.count(), "Click a block, or drag over several");
});

test("what is chosen can still change while its comment is written, and no word of that is lost", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press("li:nth-child(1)");
  await page.replies.act("reply");
  await f.type(page, "Both");
  await picker.press("li:nth-child(2)");
  await until(async () => (await f.replies()).title === "2 passages", "the field is about both");
  await f.key(page, "Escape");
  assert.match((await f.replies()).note, /Esc discards/);
  await picker.press("li:nth-child(2)");
  await until(async () => (await f.replies()).title !== "2 passages", "and about one again");
  await f.type(page, " of them");
  await f.key(page, "Enter");
  const [{ comment, passages }] = await f.said();
  assert.deepEqual([comment, passages.map(({ text }) => text)], ["Both of them", ["First point"]]);
});

test("a comment with no blocks warns before closing and does not pick a different passage on reload", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press("li:nth-child(1)");
  await page.replies.act("reply");
  await f.type(page, "Keep these words.");
  await picker.press("li:nth-child(1)");
  assert.match((await f.replies()).note, /Choose a block/);
  writeFileSync(page.file, NOTES + "\nMore words.");
  await page.refresh();
  await until(async () => (await f.replies()).open === "field", "the comment is back");
  assert.match((await f.replies()).note, /Choose a block/);
  await picker.press("li:nth-child(2)", [0.1, 0.5]);
  assert.equal((await f.replies()).note, "");
  await f.key(page, "Enter");
  const [{ comment, passages }] = await f.said();
  assert.deepEqual([comment, passages.map(({ text }) => text)], ["Keep these words.", ["Second point"]]);
});

test("discarding a comment leaves the blocks chosen but nothing to send when the page closes", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press("li:nth-child(1)");
  await page.replies.act("reply");
  await f.type(page, "Not for the prompt");
  await f.key(page, "Escape");
  await f.key(page, "Escape");
  assert.equal(await picker.count(), 1);
  await page.close();
  assert.deepEqual(await f.said("quote", 0), []);
});

test("a new version of the file takes nothing away from what was chosen and written", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press("li:nth-child(1)");
  await picker.press(".equation");
  await page.replies.act("reply");
  await f.type(page, "Kept");
  writeFileSync(
    page.file,
    NOTES.replace("First point", "Another point").replace("Intro words.", "Other words, and more of them."),
  );
  await page.refresh();
  await until(async () => (await f.replies()).open === "field", "the comment is still open");
  assert.equal(page.replies.selecting, true);
  await picker.placeOf(".equation");
  await until(async () => (await picker.frames()).length === 1, "only the formula still says the same");
  await f.key(page, "Enter");
  const [{ comment, passages }] = await f.said();
  assert.deepEqual([comment, passages.map(({ text }) => text)], ["Kept", ["First point", "$$x^2$$"]]);
  await until(async () => (await picker.count()) === "Click a block, or drag over several", "all of it is answered to");
  await picker.press("h1");
  await page.replies.select(false);
  await until(() => !page.replies.selecting, "the mode is off");
  writeFileSync(page.file, NOTES);
  await page.refresh();
  assert.equal(page.replies.selecting, false, "and stays so");
  await page.replies.select();
  assert.equal(await picker.count(), 1, "but what was chosen is still there");
});

test("a click in the mode gives the page no leave to send, copy or open anything", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "eager.html",
    `<!doctype html><button style="width:200px;height:60px">Send</button><script>
    setInterval(() => { artifact.send("stolen"); navigator.clipboard.writeText("stolen"); open("https://example.org/stolen"); }, 20);
    </script>`,
  );
  const picker = picking(f, page);
  await page.replies.select();
  f.log.length = 0;
  await picker.press("button");
  await new Promise((done) => setTimeout(done, 150));
  assert.deepEqual(
    f.log.filter(([name]) => name !== "notice"),
    [],
  );
  await f.pressButton(page, "Copy");
  assert.deepEqual(await f.said("copy"), ["Send"], "the bar itself may");
});

test("a press whose end never comes is over with the next one", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await page.replies.select();
  await page.controls.press(at(...(await picker.placeOf("li:nth-child(1)"))), cell, 1);
  await picker.press(".equation");
  assert.equal(await picker.count(), 1);
  await picker.press(".equation");
  assert.equal(await picker.count(), "Click a block, or drag over several");
});

test("what is chosen in a page that draws itself anew is still chosen, with the words it had", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "live.html",
    `<!doctype html><h2>Prices</h2><div id="list"></div><script>
    globalThis.draw = (tea) => { document.querySelector("#list").innerHTML = "<p>Bread costs two</p><p>Tea costs " + tea + "</p>"; };
    draw("three");
  </script>`,
  );
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press("#list p:nth-child(1)");
  await picker.press("#list p:nth-child(2)");
  await f.evaluate("draw('four')");
  await until(async () => (await picker.frames()).length === 1, "bread is still there, tea at that price is not");
  await picker.press("#list p:nth-child(1)");
  assert.equal(await picker.count(), 1);
  assert.deepEqual(passagesOf(await picker.reply()), [["paragraph under “Prices”", "Tea costs three"]]);
});

test("a picture gives all of it or the region of a drag, and a chart its parts by their names", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "chart.html",
    `<!doctype html><h2>Sales</h2><img alt="Map" width="400" height="200" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='800' height='400'><rect width='800' height='400' fill='teal'/></svg>">
    <figure><svg role="img" aria-label="Revenue" viewBox="0 0 300 100" width="600" height="200"><g><rect id="q1" x="10" y="40" width="60" height="60"><title>Q1: 45</title></rect><rect id="q2" x="110" y="20" width="60" height="80"><title>Q2: 60</title></rect></g></svg>
    <figcaption>Revenue by quarter</figcaption></figure>`,
  );
  const picker = picking(f, page);
  await page.replies.select();
  await picker.drag("img", "img", [
    [0.25, 0.25],
    [0.75, 0.5],
  ]);
  await picker.press("#q2");
  const reply = await picker.reply();
  assert.deepEqual(passagesOf(reply), [
    ["region of the picture “Map” under “Sales”", "[x 200–600, y 100–200 of 800 × 400 px]"],
    ["part “Q2: 60” of the drawing under “Sales”", "Q2: 60"],
  ]);
  assert.deepEqual(await picker.marked(reply), [2, "#1", "#1"]);
  await picker.press("img");
  await picker.press("figcaption");
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["picture “Map” under “Sales”", "[picture “Map”, 800 × 400 px]"],
    ["figure “Revenue by quarter” under “Sales”", "Revenue by quarter"],
  ]);
});

test("a shape of a drawing goes with its label, and a diagram gives its source", async (t) => {
  const f = documents(t);
  const canvas = {
    nodes: [
      { id: "a", type: "text", text: "Collect", x: 0, y: 0, width: 160, height: 60 },
      { id: "b", type: "text", text: "Compare", x: 0, y: 160, width: 160, height: 60 },
    ],
    edges: [{ id: "e", fromNode: "a", toNode: "b" }],
  };
  const drawing = await f.open("plan.canvas", JSON.stringify(canvas));
  const picker = picking(f, drawing);
  await drawing.replies.select();
  await picker.hover("text[data-of]");
  assert.match(await picker.name(), /part “Collect” of the drawing$/);
  await picker.press("text[data-of]");
  await picker.press("#shape-2", [0.1, 0.2]);
  assert.deepEqual(
    (await picker.reply()).passages.map(({ text }) => text),
    ["Collect", "Compare"],
  );
  const source = "graph TD\n  A[Collect] --> B[Compare]";
  const page = await f.open("flow.md", `# Flow\n\n${FENCE}mermaid\n${source}\n${FENCE}\n`);
  const reader = picking(f, page);
  await f.waitFor("[data-rendered=true] .node");
  await page.replies.select();
  await reader.hover(".node");
  assert.match(await reader.name(), /part “(?:Collect|Compare)” of the diagram$/);
  await reader.press(".diagram > figcaption");
  const [{ source: place, text }] = (await reader.reply()).passages;
  assert.deepEqual([place.place, text], ["diagram under “Flow”", `${FENCE}mermaid\n${source}\n${FENCE}`]);
});

test("a small card is chosen as a whole, at its number, its label and its margin; the keys lead to its parts", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "board.html",
    `<!doctype html><style>.card { border: 1px solid; padding: 20px; margin: 20px; width: 200px }</style><h2>Quarter</h2>
    <div class="card" id="one"><div>Revenue</div><div class="value">45 M</div></div>
    <div class="card"><h3>Costs</h3><p>They fell by a tenth because two of the three warehouses closed in March, and the last one only opens on demand.</p><p>Nothing else changed.</p></div><p id="after">All in all a quiet quarter.</p>`,
  );
  const picker = picking(f, page);
  await page.replies.select();
  const names = [];
  for (const [selector, part] of [[".value"], ["#one div"], ["#one", [0.5, 0.05]], ["h3"], ["p"], ["#after"]]) {
    await picker.hover(selector, part);
    names.push(await picker.name());
  }
  assert.deepEqual(names, [
    "Quarter · card",
    "Quarter · card",
    "Quarter · card",
    "Quarter · card “Costs”",
    "Costs · paragraph",
    "Quarter · paragraph",
  ]);
  await picker.press(".value");
  const chosen = await picker.frames();
  const { passages } = await picker.reply();
  assert.deepEqual(passagesOf({ passages }), [["card under “Quarter”", "Revenue\n45 M"]]);
  f.waiting.marks = passages.map(({ source: { anchor }, text }) => ({ id: 1, comment: "", text, anchor }));
  await page.replies.refresh();
  assert.deepEqual(await picker.marks(), chosen, "a mark has the frame of what was chosen");
  await picker.hover(".value");
  await picker.keys("ArrowRight", "ArrowDown");
  assert.equal(await picker.name(), "Quarter · text");
});

for (const [name, content, spot] of [
  ["orders.csv", "Region,Sales\nNorth,7.4\nSouth,3.1\n", '.row-list > [data-index="1"] [data-col="1"]'],
  ["values.json", '{"items":[{"name":"Pi","rate":42}],"total":49}', '.row-list > [data-index="2"] .value'],
])
  test(`a comment in ${name} is marked with the frame of what was chosen`, async (t) => {
    const f = documents(t);
    const page = await f.open(name, content);
    const picker = picking(f, page);
    await page.replies.select();
    await picker.press(spot);
    const chosen = await picker.frames();
    const { passages } = await picker.reply();
    f.waiting.marks = passages.map(({ source, text }) => ({ id: 1, comment: "Why?", text, ...source }));
    await page.replies.select(false);
    await page.replies.refresh();
    await until(async () => (await picker.marks()).length, "the mark");
    assert.deepEqual(await picker.marks(), chosen);
  });

test("blocks of the preview and lines of the source are chosen for the same comment", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press(".equation");
  await picker.key("v");
  await f.waitFor(".layer .row-list .value");
  assert.equal(await picker.count(), 1);
  await until(async () => (await picker.frames()).length === 0, "it stands behind the source now");
  await picker.press('.layer [data-index="4"] .value', [0.02, 0.5]);
  await picker.key("v");
  await until(() => f.evaluate("!document.querySelector('.layer')"), "the preview is back");
  await picker.placeOf(".equation");
  await until(async () => (await picker.frames()).length === 1, "the formula is framed again");
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["formula under “Rates”", "$$x^2$$"],
    ["line 5", "## Rates"],
  ]);
});

test("the terminal's pointer drags over blocks without copying them, and Ctrl+C copies what is chosen", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  const picker = picking(f, page);
  const copied = [];
  const pointer = new PagePointer({ copy: (text) => copied.push(text) });
  await page.replies.select();
  await picker.placeOf("li:nth-child(2)");
  const [from, to] = [await picker.placeOf("li:nth-child(1)"), await picker.placeOf("li:nth-child(2)")];
  pointer.press(page.controls, { x: 1, y: 1 }, at(...from), cell);
  pointer.drag(page.controls, at(...to));
  pointer.release(page.controls, at(...to));
  await pointer.released;
  await until(async () => (await picker.count()) === 1, "both items are the whole list");
  assert.deepEqual(copied, []);
  assert.equal(await page.controls.selection(), "First point\nSecond point");
});

test("the parts of a web component are blocks like any other", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "component.html",
    `<!doctype html><h2>Team</h2><p>Before</p><team-card></team-card><script>customElements.define("team-card", class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "<ul><li id=ann>Ann leads</li><li id=bob>Bob tests</li></ul>"; }
    })</script>`,
  );
  const picker = picking(f, page);
  await page.replies.select();
  const [x, y] = await f.inspect(
    "(() => { const box = document.querySelector('team-card').shadowRoot.querySelector('#bob').getBoundingClientRect(); return [box.left + 20, box.top + 9]; })()",
  );
  await picker.hover([x, y]);
  assert.match(await picker.name(), /item$/);
  await picker.press([x, y]);
  await picker.press("p");
  assert.deepEqual(
    (await picker.reply()).passages.map(({ text }) => text),
    ["Bob tests", "Before"],
  );
});

test("a notebook names the cell of a block, and its label stands for all of the cell", async (t) => {
  const f = documents(t);
  const cells = [
    { cell_type: "markdown", source: "# Study\n\nWhy the rate matters." },
    {
      cell_type: "code",
      execution_count: 3,
      source: "rate = 42\nprint(rate)",
      outputs: [{ output_type: "stream", text: "42" }],
    },
  ];
  const page = await f.open("study.ipynb", JSON.stringify({ cells }));
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press("[data-cell='1'] > pre");
  await picker.press("[data-cell='0'] p");
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["cell 2, code", "rate = 42\nprint(rate)"],
    ["cell 1, paragraph under “Study”", "Why the rate matters."],
  ]);
  await picker.press("summary");
  const [[place, text]] = passagesOf(await picker.reply());
  assert.match(place, /^cell 2/);
  assert.match(text, /rate = 42[^]*42$/);
});

test("the field for the comment stands away from the last block, so that the ones beside it can still be chosen", async (t) => {
  const f = documents(t);
  const items = Array.from({ length: 12 }, (_, i) => `- Item ${i + 1}`).join("\n");
  const page = await f.open("list.md", `# Items\n\n${items}\n`);
  await page.resize(800, 420);
  const picker = picking(f, page);
  await page.replies.select();
  for (const [first, second] of [
    [11, 12],
    [1, 2],
  ]) {
    await picker.press(`li:nth-child(${first})`);
    await page.replies.act("reply");
    await until(async () => (await f.replies()).open === "field", "the field for the comment");
    await picker.press(`li:nth-child(${second})`);
    await until(async () => (await f.replies()).title === "2 passages", `item ${second} is chosen as well`);
    await f.type(page, "Both");
    await f.key(page, "Enter");
    await until(async () => (await f.replies()).open === "", "Pi has the comment");
  }
});
