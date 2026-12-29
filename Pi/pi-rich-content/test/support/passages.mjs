import assert from "node:assert/strict";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PageQuotes } from "../../src/replies/page-quotes.ts";

/** What the chat gets of the passage that is answered to when `act` is over. */
export async function quoted(f, page, act) {
  const count = f.log.filter(([name]) => name === "quote").length;
  await act();
  const passage = (await f.said("quote", count + 1)).at(-1);
  // The page clears its selection after the chat takes the comment. Let that finish before selecting the next passage.
  await until(() => !page.replies.open, "the accepted comment has closed");
  return new Promise((resolve) => {
    const quotes = new PageQuotes({
      bar: () => ({}),
      marked: () => {},
      quote: ({ comment, passages }) => {
        assert.equal(passages.length, 1);
        resolve({ ...passages[0], ...(comment ? { comment } : {}) });
      },
    });
    quotes.events(page.file, () => "Title").quote(passage, false);
  });
}

/** Writes a comment about what is selected, as a user does. */
export async function comment(f, page, words = "Why?") {
  await until(async () => (await f.replies()).open === "bar", "the bar beside the selection");
  await page.replies.act("reply");
  await f.type(page, words);
}

export const answer = (f, page, words) =>
  quoted(f, page, async () => {
    await comment(f, page, words);
    await f.key(page, "Enter");
  });

/** Selects by a script, once the page has heard that the last selection is gone. */
export const select = (f, how) =>
  f.evaluate(`(async () => {
    getSelection().removeAllRanges();
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    ${how};
  })()`);

/** Answers to what a script selects, for which no bar comes by itself. A reply quotes what Copy gives. */
export async function answerTo(f, page, how) {
  await select(f, how);
  const copied = await page.controls.selection();
  const quote = await quoted(f, page, async () => {
    assert.ok(await page.replies.act("reply"), `Nothing is selected by ${how}`);
    await f.key(page, "Enter");
  });
  if (copied.length < 6000) assert.equal(quote.text, copied);
  return quote;
}

export const passageOf = ({ source: { anchor }, text }) => ({ text, anchor });

/** Marks these quotes in the page, as while they wait at the prompt. */
export async function mark(f, page, ...quotes) {
  f.waiting.marks = quotes.map((quote, index) => ({ id: index + 1, ...passageOf(quote) }));
  await page.replies.refresh();
}
