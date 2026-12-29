import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import { samples } from "../support/formats.mjs";
import { slides, word } from "../support/ooxml.mjs";
import { answer, mark, passageOf } from "../support/passages.mjs";
import { writePdf } from "../support/pdf.mjs";

const WORDS = "OrbitText";
/** Where the words stand in each kind of document, which nearly all of the samples have in common. */
const PLACES = {
  "run.ipynb": "cell 2",
  "options.json": "$.branch.value",
  "options.yaml": "$.branch[0].name",
  "options.toml": "$.branch.value",
  "options.xml": "/sample/branch",
  "change.patch": "file, line 1",
  "data.sqlite": 'A"B, row 1, column name',
  "data.parquet": "row 1, column name",
  "book.epub": undefined,
  "files.zip": "row 1, column Name",
  "files.tar": "row 1, column Name",
  "OrbitText.gz": "row 1, column Name",
  "mail.eml": undefined,
  "face.woff2": "after “Chinese characters use a system fallback font.”",
  "sketch.excalidraw": undefined,
  "plan.drawio": undefined,
  "ideas.canvas": undefined,
  "chart.mmd": undefined,
  "plan.dot": undefined,
  "talk.key": "page 2",
  "events.log": "line 1",
  "letter.docx": "page 1",
  "board.pptx": "slide 1",
  "book.pdf": "page 1",
  "notes.md": undefined,
  "code.ts": "line 2",
  "list.csv": "row 2, column Name",
  "page.html": undefined,
};
const OTHER_WORDS = { "talk.key": "Last chapter", "book.pdf": "Section 21", "face.woff2": "quick brown" };

const GROUPS = 3;
for (let group = 0; group < GROUPS; group++)
  test(`every kind of document quotes what Copy gives, marks it and leads back to it, group ${group + 1}`, async (t) => {
    const f = documents(t);
    writePdf(join(f.directory, "book.pdf"), 0, 4);
    const files = {
      ...samples(f.directory),
      "letter.docx": word(`<w:p><w:r><w:t>Some ${WORDS} here</w:t></w:r></w:p>`),
      "board.pptx": slides(`${WORDS} grew`, "More"),
      "notes.md": `Some **${WORDS}** here.`,
      "code.ts": `let first = 1;\nlet ${WORDS} = 2;\n`,
      "list.csv": `Name,Rate\n${WORDS},2\n`,
      "page.html": `<!doctype html><p>Some ${WORDS} here.</p>`,
    };
    for (const [name, place] of Object.entries(PLACES).filter((_, index) => index % GROUPS === group)) {
      const page = await f.open(name, files[name]);
      await f.dragText(page, OTHER_WORDS[name] ?? WORDS);
      const copied = await page.controls.selection();
      assert.ok(copied.includes(OTHER_WORDS[name] ?? WORDS), name);
      const quote = await answer(f, page);
      assert.deepEqual([quote.text, quote.source.place], [copied, place], name);
      await mark(f, page, quote);
      const marked = async () => (await f.colored()).join() === copied || (await f.replies()).cells === 1;
      assert.ok(await marked(), `${name} is marked`);
      await page.load();
      await page.drawn();
      await page.replies.refresh();
      await until(marked, `${name} is marked after it was loaded anew`);
      await page.replies.reveal(passageOf(quote));
      await until(async () => (await page.controls.selection()) === copied, `the way back in ${name}`);
    }
  });
