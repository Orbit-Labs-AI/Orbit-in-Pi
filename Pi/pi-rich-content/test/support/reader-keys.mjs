import assert from "node:assert/strict";
import { pageInput } from "../../src/browser/page-keys.ts";
import { tui } from "./host.mjs";

export async function readerKeys(f, page) {
  const key = (value) => page.controls.input(pageInput(tui, value));
  const initial = await f.element(".scale", "parseInt(e.textContent)");
  await key("\x1b");
  assert.ok(await f.inspect("document.activeElement.type!=='search'"), "Escape releases the search field");
  await key("+");
  await f.waitFor(".scale", `parseInt(e.textContent)>${initial}`);
  await key("-");
  await f.waitFor(".scale", `parseInt(e.textContent)<=${initial}+1`);
  await key("-");
  await f.waitFor(".scale", `parseInt(e.textContent)<${initial}`);
  await key("0");
  await f.waitFor(".scale", `parseInt(e.textContent)===${initial}`);
  if (await f.element("button[title=Contents]", "!e.hidden")) {
    await key("o");
    await f.waitFor(".index", "!e.hidden && e.children.length");
    await key("\x1b");
    assert.ok(await f.element(".index", "e.hidden"));
  }
  if (await f.element(".at", "!e.parentNode.hidden")) {
    await key("g");
    assert.ok(await f.element(".at", "document.activeElement===e"));
    await key("\x1b");
  }
  await key("/");
  await f.waitFor("input[type=search]", "document.activeElement===e");
  await key("\x1b");
  assert.deepEqual(page.problems, []);
}
