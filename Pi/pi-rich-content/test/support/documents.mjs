import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PageSession } from "../../src/browser/page-session.ts";
import { at, cell, fixture } from "./pages.mjs";

// Inspect the same DOM the user acts on. There is no second browser or copy of the reader in the tests.
export function documents(t, options) {
  const f = fixture(t, { scale: () => 1, ...options });
  const open = PageSession.open;
  let tab;
  t.mock.method(PageSession, "open", async (...args) => (tab = await open(...args)));
  const inspect = (expression) => tab.inspect(expression);
  /** In the world of the page's own scripts. */
  const evaluate = (expression) => tab.evaluate(expression);
  /** A picture of a part of the page, one pixel for each of CSS, also of what is outside the window. */
  const capture = async (clip) => {
    const shot = { format: "png", captureBeyondViewport: true, clip: { ...clip, scale: 1 } };
    return (await tab.ask("Page.captureScreenshot", shot)).data;
  };
  const element = (selector, what) =>
    inspect(`(() => {const e=document.querySelector(${JSON.stringify(selector)});return e && (${what});})()`);
  const waitFor = (selector, what = "e.textContent") =>
    until(
      () => element(selector, what),
      () => `${selector}: ${what}`,
    );
  const click = async (page, selector) => {
    const { x, y } = await waitFor(
      selector,
      "e.getBoundingClientRect().width && ({x:e.getBoundingClientRect().left+e.getBoundingClientRect().width/2,y:e.getBoundingClientRect().top+e.getBoundingClientRect().height/2})",
    );
    await f.click(page, x, y);
  };

  /** Drags from the beginning of one text of the page to the end of the next other one, once both are drawn and in view. */
  const dragText = async (page, from, to = from) => {
    const find = `(async () => {
      const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const boxOf = ({ index, node }, more = 0) => {
        const range = new Range();
        range.setStart(node, index + more);
        range.setEnd(node, index + more + 1);
        return range.getBoundingClientRect();
      };
      const both = () => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const next = (text, start) => {
          for (let node = start ?? walker.nextNode(); node; node = walker.nextNode()) {
            const place = { node, index: node.data.indexOf(text) };
            if (place.index >= 0 && !node.parentElement.closest("script,.katex-mathml") && boxOf(place).width) return place;
          }
        };
        const first = next(${JSON.stringify(from)});
        return [first, first && next(${JSON.stringify(to)}, first.node)];
      };
      await frames();
      const [start] = both();
      if (!start) return undefined;
      const { bottom, top } = boxOf(start);
      if (top < 0 || bottom > innerHeight - 60) start.node.parentElement.scrollIntoView({ block: "center" });
      await frames();
      const [first, last] = both();
      if (!last) return undefined;
      const [one, other] = [boxOf(first), boxOf(last, ${to.length - 1})];
      return [[one.left + 1, one.top + one.height / 2], [other.right - 1, other.top + other.height / 2]];
    })()`;
    const ends = await until(
      () => inspect(find),
      () => `${from} … ${to} in the page`,
    );
    await f.drag(page, ...ends);
  };

  /** What the page shows of answers, which neither its scripts nor these can reach: only Chrome itself looks inside. */
  const shown = async () => {
    const { root } = await tab.call("DOM.getDocument", { depth: -1, pierce: true });
    const all = (node) => [node, ...[...(node.children ?? []), ...(node.shadowRoots ?? [])].flatMap(all)];
    const host = all(root).find(({ localName }) => localName === "pi-replies");
    const textOf = (node) =>
      all(node)
        .map(({ nodeValue }) => nodeValue)
        .join("");
    const nodes = (host ? all(host) : []).map((node) => {
      const attributes = Object.fromEntries(
        (node.attributes ?? []).flatMap((name, i, list) => (i % 2 ? [] : [[name, list[i + 1]]])),
      );
      return {
        ...attributes,
        backendNodeId: node.backendNodeId,
        name: node.localName,
        text: textOf(node),
        visible: !("hidden" in attributes),
      };
    });
    return nodes;
  };
  const replies = async () => {
    const nodes = await shown();
    const named = (name) => nodes.filter((node) => node.class?.split(" ").includes(name));
    const [box] = named("box");
    const open = box?.visible === true && !/visibility: hidden/.test(box.style ?? "");
    return {
      open: !open ? "" : nodes.find(({ name }) => name === "form").visible ? "field" : "bar",
      buttons: nodes.filter(({ name }) => name === "button").map(({ text }) => text),
      numbers: named("number").map(({ text }) => text),
      cells: named("mark").length,
    };
  };
  /** Presses a button of the bar with the mouse. */
  const pressButton = async (page, label) => {
    const { backendNodeId } = (await shown()).find(({ name, text }) => name === "button" && text.startsWith(label));
    const { model } = await tab.call("DOM.getBoxModel", { backendNodeId });
    const [left, top, right, , , bottom] = model.border;
    const middle = at((left + right) / 2, (top + bottom) / 2);
    await page.controls.release(await page.controls.press(middle, cell, 1), 1);
  };
  const type = (page, text) => page.controls.input({ kind: "text", text });
  /** What an input method shows while a word is being chosen. */
  const compose = (text) =>
    tab.call("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const key = async (page, name, code = { Enter: 13, Escape: 27 }[name]) => {
    const press = { kind: "key", key: name, code: name, keyCode: code, modifiers: 0 };
    await page.controls.input({ ...press, event: "down", ...(name === "Enter" ? { text: "\r" } : {}) });
    await page.controls.input({ ...press, event: "up" });
  };
  const said = async (what = "quote", count = 1) => {
    const passages = () => f.log.filter(([name]) => name === what).map(([, passage]) => passage);
    await until(
      () => passages().length >= count,
      () => `${count} × ${what} in ${JSON.stringify(f.log)}`,
    );
    return passages();
  };
  /** What is colored in the page now. */
  const colored = () => inspect('[...(CSS.highlights.get("pi-reply") ?? [])].map(String)');
  return {
    ...f,
    capture,
    inspect,
    evaluate,
    element,
    waitFor,
    click,
    dragText,
    replies,
    pressButton,
    type,
    compose,
    key,
    said,
    colored,
  };
}
