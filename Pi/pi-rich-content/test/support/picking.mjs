import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PageQuotes } from "../../src/replies/page-quotes.ts";
import { at, cell } from "./pages.mjs";

const boxOf = ({ style }) => ["left", "top", "width", "height"].map((side) => parseFloat(style.split(`${side}: `)[1]));

/** What somebody does, and sees, while choosing blocks of a page. */
export function picking(f, page) {
  /** Until the page has drawn what the last move of the pointer or key asks for. */
  const drawn = () =>
    f.inspect("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))))");
  const measure = (selector, [x, y]) =>
    f.waitFor(
      selector,
      `(() => {
        const { bottom, top } = e.getBoundingClientRect();
        if (top < 50 || bottom > innerHeight - 70) e.scrollIntoView({ block: "center" });
        const box = e.getBoundingClientRect();
        return box.width > 0 && [box.left + box.width * ${x}, box.top + box.height * ${y}];
      })()`,
    );
  /** A place in an element, in parts of its size, once nothing above it moves any more. */
  const placeOf = async (selector, part = [0.5, 0.5]) => {
    if (Array.isArray(selector)) return selector;
    for (let last = ""; ;) {
      const place = await measure(selector, part);
      if (String(place) === last) return place;
      last = String(place);
      await drawn();
    }
  };
  const named = async (name) => (await f.shown()).filter((node) => node.class === name);
  const press = async (selector, part, modifiers = 0) => {
    const [x, y] = await placeOf(selector, part);
    const pointer = { ...at(x, y), modifiers };
    await page.controls.release(await page.controls.press(pointer, cell, 1), 1);
    await drawn();
  };
  const key = async (name, modifiers = 0) => {
    const code = { " ": 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[name];
    await f.key(page, name, code, modifiers);
    await drawn();
  };
  return {
    drawn,
    placeOf,
    press,
    key,
    keys: async (...names) => {
      for (const name of names) await key(name);
    },
    hover: async (selector, part) => {
      await page.controls.move(at(...(await placeOf(selector, part))), 0);
      await drawn();
    },
    drag: async (from, to, [start, end] = []) => {
      await f.drag(page, await placeOf(from, start), await placeOf(to, end));
      await drawn();
    },
    /** What the block under the pointer is called; it begins with ✓ when that is chosen. */
    name: async () => (await named("name"))[0]?.text,
    /** How many blocks the bar says are chosen, or what it says instead. */
    count: async () => {
      await drawn();
      const [{ text } = {}] = (await named("count")).filter(({ visible }) => visible);
      return text && (Number.parseInt(text, 10) || text);
    },
    /** The boxes around what is chosen, as `[left, top, width, height]`. */
    frames: async () => {
      const nodes = await f.shown();
      const from = nodes.findIndex(({ class: name }) => name === "chosen");
      const to = nodes.findIndex(({ class: name }) => name === "cursor");
      return nodes
        .slice(from + 1, to)
        .filter(({ name }) => name === "i")
        .map(boxOf);
    },
    /** The frames of what is answered to at the prompt. */
    marks: async () => (await named("mark")).map(boxOf),
    /** What a reply is about has frames and its number, also once the mode is off; gives how many of each there are. */
    marked: async ({ passages }, expected = passages.length) => {
      await page.replies.select(false);
      f.waiting.marks = passages.map(({ source: { anchor, place }, text }) => ({
        id: 1,
        comment: "Why?",
        text,
        anchor,
        place,
      }));
      await page.replies.refresh();
      await until(async () => (await f.replies()).cells >= expected, `${expected} frames`);
      const { cells, numbers } = await f.replies();
      f.waiting.marks = [];
      await page.replies.refresh();
      await page.replies.select(true);
      return [cells, ...numbers];
    },
    /** Answers to all that is chosen, and gives what the chat gets. */
    reply: async (words = "Why?") => {
      const count = f.log.filter(([name]) => name === "quote").length;
      await page.replies.act("reply");
      await until(async () => (await f.replies()).open === "field", "the field for the comment");
      await f.type(page, words);
      await f.key(page, "Enter");
      const said = (await f.said("quote", count + 1)).at(-1);
      let reply;
      const quotes = new PageQuotes({ bar: () => ({}), marked: () => {}, quote: (quote) => (reply = quote) });
      quotes.events(page.file, () => "Title").quote(said, false);
      return reply;
    },
  };
}
