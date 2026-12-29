import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { PageBrowser } from "../../src/browser/pages.ts";
export const cell = { width: 8, height: 20 };
export const at = (x, y) => ({ x, y, modifiers: 0 });

/** A folder with pages and the private browser of a session, with everything a page asks for recorded. */
export function fixture(t, options = {}, Browser = PageBrowser) {
  t.after(() => browser.dispose());
  const directory = tempDir(t, "rich-page-");
  const log = [];
  /** What the chat has at its prompt from these pages. */
  const waiting = { marks: [], bar: { shown: true, reply: "⌃⇧R", aside: "⌃⇧Q" } };
  const record = (name) => (value) => {
    log.push([name, value]);
  };
  const browser = new Browser({
    executable: () => undefined,
    online: () => true,
    scale: () => 2,
    appearance: () => "dark",
    stateFolder: join(directory, "state"),
    downloadFolder: directory,
    saved: (_file, path) => {
      log.push(["saved", path]);
    },
    events: () => ({
      moved: options.moved,
      send: record("send"),
      copy: record("copy"),
      open: record("open"),
      notice: record("notice"),
      question: () => {},
      caret: () => {},
      quote: (passage, aside) => {
        log.push([aside ? "aside" : "quote", passage]);
      },
      marks: () => waiting,
    }),
    ...options,
  });

  const write = (name, html) => {
    const file = join(directory, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
    return file;
  };
  const open = async (name, html) => {
    const page = await browser.page(html === undefined ? join(directory, name) : write(name, html));
    await page.resize(800, 600);
    await page.refresh();
    await page.drawn();
    return page;
  };
  const click = async (page, x, y) => {
    await page.controls.release(await page.controls.press(at(x, y), cell, 1), 1);
    await page.responds();
  };
  const text = async (page) => (await page.describe()).text;
  /** Drags over the page as a hand does. */
  const drag = async (page, from, to) => {
    await page.controls.press(at(...from), cell, 1);
    for (const part of [0.3, 0.6, 1])
      await page.controls.move(at(from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part), 1);
    await page.controls.release(at(...to), 1, true);
  };
  return { directory, browser, log, waiting, write, open, click, drag, text };
}
