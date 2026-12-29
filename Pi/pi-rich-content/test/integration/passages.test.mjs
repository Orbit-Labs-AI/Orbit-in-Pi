import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import { word } from "../support/ooxml.mjs";
import { answer, answerTo, mark, passageOf, select } from "../support/passages.mjs";
import { writePdf } from "../support/pdf.mjs";

const PAGE = '<!doctype html><meta charset="utf-8">';

test("a passage has every word one sees between its ends, however the page draws it, and none that is hidden", async (t) => {
  const f = documents(t);
  const page = await f.open("words.html", PAGE);
  const shadow = (html) =>
    `document.querySelector("x-part").attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(html)}`;
  for (const [body, expected, prepare = ""] of [
    ['<p>Alice <span style="display:contents">did not</span> sign.</p>', "Alice did not sign."],
    [
      '<p>Alice <span style="display:contents"><i style="display:contents">did not</i></span> sign.</p>',
      "Alice did not sign.",
    ],
    ['<p>Alice did <span style="display:contents;visibility:hidden">not</span> sign.</p>', "Alice did sign."],
    [
      '<p>Alice did <span style="visibility:hidden">maybe <b style="display:contents;visibility:visible">not</b></span> sign.</p>',
      "Alice did not sign.",
    ],
    ['<p>Alice did <u style="display:none"><b style="display:contents">not</b></u> sign.</p>', "Alice did sign."],
    [
      '<div style="display:grid"><div style="display:contents"><span>Rate</span><span>42</span></div></div>',
      "Rate\n42",
    ],
    [
      '<div class="article"><p>Begin</p><figure><figcaption>photo 12</figcaption></figure><p>End</p></div>',
      "Begin\n\nphoto 12\nEnd",
    ],
    ['<div class="row-list"><span class="number">7</span> points</div>', "7 points"],
    ["<p>A</p><details><summary>More</summary>kept back</details><p>B</p>", "A\n\nMore\nB"],
    ["<p>A</p><details><summary>More</summary><p>kept back</p></details><p>B</p>", "A\n\nMore\nB"],
    ["<p>A</p><details open><summary>More</summary>shown</details><p>B</p>", "A\n\nMore\nshown\nB"],
    ['<p>A</p><div style="content-visibility:hidden">kept back</div><p>B</p>', "A\n\nB"],
    ["<p>A</p><canvas>No canvas here</canvas><video>No video here</video><p>B</p>", "A\n\nB"],
    ["<p>A <progress>50 %</progress> B</p>", "A B"],
    ["<p>A <span inert>out of reach</span> B</p>", "A B"],
    [
      "<p>Alice <x-part></x-part> sign.</p>",
      "Alice did not sign.",
      shadow("did <b>not</b><style>b { color: red }</style>"),
    ],
    ["<p>Alice <x-part>not</x-part> sign.</p>", "Alice did not sign.", shadow("did <slot>always</slot>")],
    ["<p>Alice <x-part>once</x-part> signs.</p>", "Alice signs.", shadow("<slot name=other></slot>")],
  ]) {
    await f.evaluate(`document.body.innerHTML = ${JSON.stringify(body)}; ${prepare}`);
    const { text } = await answerTo(f, page, "getSelection().selectAllChildren(document.body)");
    assert.equal(text, expected, body);
  }
});

test("in pages put together at random a passage has the letters of the browser's own copy", async (t) => {
  const f = documents(t);
  await f.open("random.html", PAGE);
  const wrong = await f.inspect(`(() => {
    let state = 11;
    const below = (limit) => Math.floor(((state = (state * 16807) % 2147483647) / 2147483647) * limit);
    const pick = (list) => list[below(list.length)];
    const STYLES = ["", "", "", "display:contents", "display:contents", "display:block", "display:inline-block", "display:flex", "display:grid",
      "display:none", "visibility:hidden", "visibility:visible", "display:contents;visibility:hidden", "display:contents;visibility:visible",
      "float:left", "position:absolute", "white-space:pre", "text-transform:uppercase", "opacity:0", "user-select:none", "user-select:text",
      "content-visibility:hidden", "display:list-item", "columns:2", "display:table-cell"];
    const TAGS = ["p", "div", "span", "b", "i", "section", "li", "td", "h2", "details", "summary", "x-part", "pre", "ruby", "rt", "label"];
    let count = 0;
    const grow = (parent, depth) => {
      for (let i = below(4) + 1; i > 0; i--) {
        if (depth > 4 || !below(3)) {
          parent.append(pick([" ", "", "\\n  "]) + "w" + ++count + pick([" ", "", "  "]));
          continue;
        }
        const tag = pick(TAGS);
        const node = document.createElement(tag);
        node.style = pick(STYLES);
        if (tag === "details") node.open = below(2);
        parent.append(node);
        grow(node, depth + 1);
        if (tag === "x-part") node.attachShadow({ mode: "open" }).innerHTML = pick(["<slot></slot>", "<p><slot></slot></p>", "<br>"]);
      }
    };
    const letters = (text) => text.replace(/\\s+/g, "").toLowerCase();
    const wrong = [];
    for (let round = 0; round < 400; round++) {
      document.body.replaceChildren();
      grow(document.body, 0);
      const texts = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) texts.push(walker.currentNode);
      if (!texts.length) continue;
      const [a, b] = [below(texts.length), below(texts.length)].sort((one, other) => one - other);
      const from = below(2);
      getSelection().setBaseAndExtent(texts[a], from, texts[b], a === b ? texts[b].length : below(texts[b].length + 1));
      // A press ends what was selected before.
      dispatchEvent(new MouseEvent("mousedown"));
      let own;
      const native = String(getSelection());
      try { own = globalThis.piReplies.copy(); } catch (error) { own = error.stack; }
      if (letters(native) !== letters(own)) wrong.push([document.body.innerHTML, native, own]);
    }
    return [count, wrong.length, wrong.slice(0, 2)];
  })()`);
  assert.ok(wrong[0] > 3000, "the pages have words");
  assert.deepEqual(wrong.slice(1), [0, []]);
});

test("preformatted text begins with the blanks that are selected, not with more or fewer", async (t) => {
  const f = documents(t);
  const lines = "    paid = 15\n    expense = 12\n\n\ttotal = 27\n";
  const cases = [
    [0, 13, "    paid = 15"],
    [2, 13, "  paid = 15"],
    [4, 13, "paid = 15"],
    [13, 30, "    expense = 12"],
    [4, 30, "paid = 15\n    expense = 12"],
    [16, 43, "  expense = 12\n\n\ttotal = 27"],
    [31, 43, "\ttotal = 27"],
    [0, 44, lines.trimEnd()],
  ];
  const web = await f.open("code.html", `${PAGE}<p>Costs</p><pre>${lines}</pre>`);
  const from = 'document.querySelector("pre").firstChild';
  for (const [start, end, expected] of cases) {
    const quote = await answerTo(f, web, `getSelection().setBaseAndExtent(${from}, ${start}, ${from}, ${end})`);
    assert.equal(quote.text, expected, `${start} to ${end}`);
    await select(f, "");
    await web.replies.reveal(passageOf(quote));
    await until(async () => (await web.controls.selection()) === expected, `back at ${JSON.stringify(expected)}`);
  }
  const fence = "`".repeat(3);
  for (const [name, source] of [
    ["notes.md", `Costs\n\n${fence}python\n    paid = 15\n    return paid\n${fence}`],
    ["study.ipynb", JSON.stringify({ cells: [{ cell_type: "code", source: "    paid = 15\n    return paid" }] })],
  ]) {
    const page = await f.open(name, source);
    await f.dragText(page, "paid", "15");
    assert.equal((await answer(f, page)).text, "paid = 15");
    await f.dragText(page, "15", "return");
    assert.equal((await answer(f, page)).text, "15\n    return");
    const { text } = await answerTo(f, page, 'getSelection().selectAllChildren(document.querySelector("pre"))');
    assert.equal(text, "    paid = 15\n    return paid");
  }
});

/** Which elements hold what is marked. */
const markedIn = (f) =>
  f.inspect('[...(CSS.highlights.get("pi-reply") ?? [])].map((range) => range.startContainer.parentElement.id).join()');

test("a passage is marked where it stood among its neighbors, never where equal words stand by now", async (t) => {
  const f = documents(t);
  const region = (name, amount, id = name) => `<h1>${name}</h1><p id="${id}">Revenue ${amount}</p>`;
  const page = await f.open("totals.html", PAGE + region("West", 45) + region("East", 90));
  const quote = await answerTo(f, page, 'getSelection().selectAllChildren(document.querySelector("#West"))');
  assert.equal(quote.text, "Revenue 45");
  for (const [body, where, why] of [
    [region("West", 45) + region("East", 90), "West", "nothing has changed"],
    [region("East", 45) + region("West", 45), "West", "the regions changed places, and both have it now"],
    [region("West", 90) + region("East", 45), "", "only the other region has it"],
    [region("East", 45), "", "its region is gone"],
    ["<p>As of today:</p>" + region("West", 45) + region("East", 90), "West", "something new stands above"],
    [region("West", 45) + region("South", 7) + region("East", 90), "West", "something new stands below"],
    [
      region("West", 45, "a") + region("East", 90, "b") + region("West", 45, "c") + region("East", 90, "d"),
      "",
      "two places have the same neighbors",
    ],
  ]) {
    writeFileSync(page.file, PAGE + body);
    await page.load();
    await page.drawn();
    await mark(f, page, quote);
    assert.equal(await markedIn(f), where, why);
  }
});

test("however the rows of a report are changed and moved, a mark never gets into another section", async (t) => {
  const f = documents(t);
  await f.open("report.html", PAGE);
  const counts = await f.inspect(`(() => {
    let state = 77;
    const below = (limit) => Math.floor(((state = (state * 16807) % 2147483647) / 2147483647) * limit);
    const pick = (list) => list[below(list.length)];
    const LABELS = ["Revenue", "Cost", "Staff", "Orders"];
    const make = () => ["West", "East", "North", "South", "Center"].slice(0, 2 + below(4))
      .map((name) => ({ name, rows: LABELS.filter(() => below(5)).map((label) => ({ label, value: 1 + below(4) })) }));
    const draw = (regions, table) => {
      const rowOf = (key, { label, value }) => table
        ? \`<tr><td>\${label}</td><td data-key="\${key}">\${value}</td></tr>\`
        : \`<p data-key="\${key}">\${label} \${value}</p>\`;
      const rowsOf = ({ name, rows }) => rows.map((row) => rowOf(name + "/" + row.label, row)).join("");
      document.body.innerHTML = regions
        .map((region) => \`<h2>\${region.name}</h2>\` + (table ? \`<table>\${rowsOf(region)}</table>\` : rowsOf(region))).join("");
    };
    const EDITS = [
      (region) => { const row = pick(region.rows); if (row) row.value = 1 + below(4); },
      (region) => region.rows.splice(below(region.rows.length), 1),
      (region, all) => all.splice(all.indexOf(region), 1),
      (_region, all) => all.reverse(),
      (region, all) => { const other = pick(all); [region.rows, other.rows] = [other.rows, region.rows]; },
      (region) => {
        const label = LABELS.find((label) => region.rows.every((row) => row.label !== label));
        if (label) region.rows.splice(below(region.rows.length + 1), 0, { label, value: 1 + below(4) });
      },
    ];
    const passages = globalThis.piPassages(globalThis.piPageText());
    const counts = { wrong: 0, right: 0, missed: 0 };
    for (let round = 0; round < 2000; round++) {
      const [regions, table] = [make(), below(2) === 1];
      draw(regions, table);
      const own = pick([...document.querySelectorAll("[data-key]")]);
      if (!own) continue;
      getSelection().selectAllChildren(own);
      const passage = passages.selected();
      for (let i = 1 + below(3); i > 0 && regions.length; i--) pick(EDITS)(pick(regions), regions);
      draw(regions, table);
      const range = passages.find(passage);
      const { startContainer: start } = range ?? {};
      const found = range && (start.closest ? start : start.parentElement).closest("[data-key]").dataset.key;
      const still = document.querySelector(\`[data-key="\${own.dataset.key}"]\`)?.textContent === own.textContent;
      if (range) counts[found === own.dataset.key ? "right" : "wrong"]++;
      else if (still) counts.missed++;
    }
    return counts;
  })()`);
  assert.equal(counts.wrong, 0);
  assert.ok(counts.right > 1000 && counts.right > 8 * counts.missed, JSON.stringify(counts));
});

test("of equal passages with equal neighbors the one that was quoted is marked, as long as nothing changes", async (t) => {
  const f = documents(t);
  const row = (id) => `<p>Open</p><p id="${id}">0</p><p>Closed</p>`;
  const page = await f.open("zeros.html", PAGE + ["a", "b", "c"].map(row).join(""));
  const quote = await answerTo(f, page, 'getSelection().selectAllChildren(document.querySelector("#b"))');
  await mark(f, page, quote);
  assert.equal(await markedIn(f), "b");
  await page.load();
  await page.drawn();
  await mark(f, page, quote);
  assert.equal(await markedIn(f), "b", "also after it was loaded anew");
  writeFileSync(page.file, PAGE + ["a", "b"].map(row).join(""));
  await page.load();
  await page.drawn();
  await mark(f, page, quote);
  assert.equal(await markedIn(f), "", "any of the three may be the one that is gone");
});

test("a whole statement is found again when everything around it was written anew, also a very long one", async (t) => {
  const f = documents(t);
  const own = "The third quarter closed with a small loss, which nobody had expected in the spring.";
  const long = Array.from({ length: 700 }, (_, i) => `Sentence ${i} of a long statement.`).join(" ");
  const chinese = "第三季度出现小幅亏损，春天时没有人预料到。";
  for (const words of [own, long, chinese]) {
    const page = await f.open("report.html", `${PAGE}<p>Before.</p><p id="own">${words}</p><p>After.</p>`);
    const quote = await answerTo(f, page, 'getSelection().selectAllChildren(document.querySelector("#own"))');
    writeFileSync(page.file, `${PAGE}<p>All new.</p><p>This, too.</p><p id="own">${words}</p><p>And the end.</p>`);
    await page.load();
    await page.drawn();
    await mark(f, page, quote);
    assert.equal(await markedIn(f), "own", words.slice(0, 40));
  }
});

test("a document and its source keep their marks apart, and a label brings the one to the front that it is from", async (t) => {
  const f = documents(t);
  for (const [name, source, words, line] of [
    ["keys.json", '{\n  "a": { "b": "versionB" },\n  "c": "not where it belongs"\n}', "versionB", "line 2"],
    ["notes.md", "# Notes\n\nThe first point\n\n- The second point", "The second point", "line 5"],
  ]) {
    const page = await f.open(name, source);
    const inFront = (layer) =>
      until(async () => (await f.evaluate("documentView().layer ?? 'preview'")) === layer, `${layer} in front`);
    await f.dragText(page, words);
    const preview = await answer(f, page);
    await f.key(page, "v", 86);
    await inFront("source");
    await mark(f, page, preview);
    assert.deepEqual(await f.colored(), [], "the same words of the source are another passage");
    await f.dragText(page, words, words, ".layer");
    const raw = await answer(f, page);
    assert.deepEqual([raw.text, raw.source.place], [words, line]);
    await mark(f, page, preview, raw);
    assert.deepEqual((await f.replies()).numbers, ["#2"]);
    for (const [quote, layer, number] of [
      [preview, "preview", "#1"],
      [raw, "source", "#2"],
      [preview, "preview", "#1"],
    ]) {
      await page.replies.reveal(passageOf(quote));
      await inFront(layer);
      await until(async () => (await page.controls.selection()) === words, `its words in the ${layer}`);
      await page.replies.refresh();
      assert.deepEqual((await f.replies()).numbers, [number]);
    }
    assert.deepEqual(await f.said("notice", 0), []);
  }
});

test("a label of an earlier version still leads to its passage, unless equal words stood there then", async (t) => {
  const f = documents(t);
  const fees = `${PAGE}<h1>Costs</h1><p>The fee is 19 percent.</p><p>Open</p><p>Open</p>`;
  const cells = ["Before", "The fee is 19 percent."].map((source) => ({ cell_type: "markdown", source }));
  writePdf(join(f.directory, "book.pdf"), 0, 4);
  // As version 0.1.2 wrote them for these files.
  for (const [name, source, anchor, text, found] of [
    ["fees.html", fees, [-1, 0, 5, 0, 23, null, false, 1590109482], "The fee is 19 percent.", true],
    ["fees.html", fees, [-1, 0, 27, 0, 31, null, true, 6158446], "Open", false],
    ["code.ts", "let first = 1;\nlet second = 2;\n", [3, 1, 0, 1, 15, "", null], "let second = 2;", true],
    ["study.ipynb", JSON.stringify({ cells }), [4, 1, 0, 1, 18, "", false, 1590109482], "The fee is 19 percent.", true],
    ["book.pdf", undefined, [0, 1, 54, 1, 75, "", false, -1262914679], "Section 3 - First chapter", true],
  ]) {
    const page = await f.open(name, source);
    if (name === "book.pdf") await f.waitFor('[data-page-number="1"] .textLayer span');
    if (name === "code.ts") {
      await f.waitFor('[data-index="1"] .value');
      anchor[5] = await f.evaluate("document.body.dataset.revision");
    }
    await mark(f, page, { text, source: { anchor: JSON.stringify(anchor) } });
    assert.deepEqual(await f.colored(), found ? [text] : [], name);
  }
});

test("in Word a passage is verified by what stands around it on its page", async (t) => {
  const f = documents(t);
  const letter = (...lines) => word(lines.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join(""));
  const page = await f.open("totals.docx", letter("West", "Revenue 45", "East", "Revenue 90"));
  await f.dragText(page, "Revenue", "45");
  const quote = await answer(f, page);
  assert.deepEqual([quote.text, quote.source.place], ["Revenue 45", "page 1"]);
  /** The lines of the page that are marked, counted from its top. */
  const marked = () =>
    f.inspect(`(() => {
      const runs = [...document.querySelectorAll("[data-ooxml-selection-run]")];
      const tops = [...new Set(runs.map((run) => run.style.top))];
      return [...(CSS.highlights.get("pi-reply") ?? [])].map((range) => tops.indexOf(range.startContainer.parentElement.closest("[data-ooxml-selection-run]").style.top));
    })()`);
  await mark(f, page, quote);
  assert.deepEqual(await marked(), [1]);
  for (const [lines, expected] of [
    [["East", "Revenue 45", "West", "Revenue 45"], [3]],
    [["West", "Revenue 90", "East", "Revenue 45"], []],
    [["Totals", "West", "Revenue 45", "East", "Revenue 90"], [2]],
  ]) {
    writeFileSync(page.file, letter(...lines));
    await page.load();
    await f.waitFor("[data-ooxml-selection-run]");
    await until(async () => (await marked()).join() === expected.join(), `${lines}: ${expected}`);
  }
});
