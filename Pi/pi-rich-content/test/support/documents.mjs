import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PageSession } from "../../src/browser/page-session.ts";
import { fixture } from "./pages.mjs";

// Inspect the same DOM the user acts on. There is no second browser or copy of the reader in the tests.
export function documents(t) {
  const f = fixture(t, { scale: () => 1 });
  const open = PageSession.open;
  let tab;
  t.mock.method(PageSession, "open", async (...args) => (tab = await open(...args)));
  const inspect = (expression) => tab.inspect(expression);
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
  return { ...f, inspect, element, waitFor, click };
}
