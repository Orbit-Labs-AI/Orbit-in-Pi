import { ask, say } from "./cards.mjs";
import { Toolbar } from "./toolbar.mjs";

/** The search and page fields have a selection of their own. */
function selectedInField() {
  const { selectionEnd, selectionStart } = document.activeElement ?? {};
  return typeof selectionStart === "number" && selectionEnd > selectionStart;
}

const VIEWS = {
  pdf: () => import("./pdf-view.mjs"),
  word: () => import("./office-view.mjs"),
  slides: () => import("./office-view.mjs"),
  sheet: () => import("./office-view.mjs"),
};

const KEYS = { "+": 1, "=": 1, "-": -1, 0: 0 };

const { reader, format, name } = document.body.dataset;
const stage = document.querySelector("#stage");
/** The page can be drawn once it shows the document, a password field or a read error. */
const ready = Promise.withResolvers();

async function show() {
  const { openView } = await VIEWS[reader]();
  const toolbar = new Toolbar(document.querySelector("header"));
  const view = await openView(stage, {
    reader,
    format,
    source: new URL(`/.pi/source/${encodeURIComponent(name)}`, location.href).href,
    changed: () => toolbar.update(),
    failed: (error) => ready.resolve(giveUp(error)),
    password: (wrong) => {
      ready.resolve();
      return ask(stage, wrong ? "That password does not open it." : "This document has a password.");
    },
  });
  toolbar.attach(view);
  // Tables and slides are drawn on a canvas, which holds no text.
  globalThis.documentText = () => view.text();
  globalThis.documentSelection = () => (selectedInField() ? undefined : view.selection?.());
  addEventListener("pi:zoom", ({ detail }) => view.zoom(detail));
  addEventListener("keydown", (event) => {
    if (event.target instanceof HTMLInputElement) return;
    const command = event.ctrlKey || event.metaKey;
    if (event.key === "/" || (command && event.key === "f")) toolbar.startFind();
    else if (!command && event.key in KEYS) view.zoom(KEYS[event.key]);
    else return;
    event.preventDefault();
  });
  takeKeys();
  await view.settled;
  if (document.activeElement === document.body) takeKeys();
}

/** The arrow and page keys scroll whatever has the focus. */
function takeKeys() {
  const scroller = [stage, ...stage.querySelectorAll("*")].find((node) =>
    /auto|scroll/.test(getComputedStyle(node).overflowY),
  );
  if (!scroller) return;
  scroller.tabIndex = 0;
  scroller.focus({ preventScroll: true });
}

/** Pi waits for this before it takes a picture of the page for the model. */
globalThis.documentReady = ready.promise;
show().catch(giveUp).then(ready.resolve);

async function giveUp(error) {
  // Text documents can be read in a plainer way where the system knows one.
  if (reader === "word" && (await fetch("/.pi/converted")).ok) {
    location.replace("/.pi/converted");
    return;
  }
  globalThis.documentText = undefined;
  console.error(error);
  say(stage, `${name} cannot be shown here.`, error.message ?? String(error));
}
