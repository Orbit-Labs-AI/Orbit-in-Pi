import { ask, say } from "./cards.mjs";
import { Toolbar } from "./toolbar.mjs";

const VIEWS = {
  office: () => import("./office-view.mjs"),
  prose: () => import("./prose-view.mjs"),
  pdf: () => import("./pdf-view.mjs"),
  table: () => import("./table-view.mjs"),
  lines: () => import("./lines-view.mjs"),
  tree: () => import("./tree-view.mjs"),
  diff: () => import("./diff-view.mjs"),
  archive: () => import("./archive-view.mjs"),
  apple: () => import("./apple-view.mjs"),
  picture: () => import("./picture-view.mjs"),
  notebook: () => import("./notebook-view.mjs"),
  mail: () => import("./mail-view.mjs"),
  font: () => import("./font-view.mjs"),
  epub: () => import("./epub-view.mjs"),
  diagram: () => import("./diagram-view.mjs"),
  mermaid: () => import("./mermaid-view.mjs"),
};

const KEYS = { "+": 1, "=": 1, "-": -1, 0: 0 };

const { reader, view: module, format, name, size } = document.body.dataset;
const stage = document.querySelector("#stage");
/** The page can be drawn once it shows the document, a password field or a read error. */
const visible = Promise.withResolvers();
const ready = Promise.withResolvers();

async function show() {
  const prepared = document.querySelector('script#prepared[type="application/json"]');
  const toolbar = new Toolbar(document.querySelector("header"), takeKeys);
  const options = {
    reader,
    format,
    name,
    size: Number(size),
    data: prepared && JSON.parse(prepared.textContent),
    source: new URL(`/.pi/source/${encodeURIComponent(name)}`, location.href).href,
    changed: () => toolbar.update(),
    activate(next) {
      view = next;
      toolbar.attach(next);
      takeKeys();
    },
    failed: (error) => ready.resolve(giveUp(error)),
    password: (wrong) => {
      ready.resolve();
      return ask(stage, wrong ? "That password does not open it." : "This document has a password.");
    },
  };
  let reason = document.body.dataset.reason;
  const written = "source" in document.body.dataset;
  let view;
  try {
    view = await (await VIEWS[module]()).openView(stage, options);
  } catch (error) {
    if (!written || module === "lines") throw error;
    reason = error.message ?? String(error);
    view = await (await VIEWS.lines()).openView(stage, { ...options, data: undefined });
  }
  prepared?.remove();
  options.data = undefined;
  if (reason) {
    console.error(reason);
    const notice = document.createElement("aside");
    notice.className = "reader-alert";
    notice.textContent = "Shown as text: " + reason.slice(0, 500);
    stage.before(notice);
  } else if (written && module !== "lines") {
    const original = view;
    let layer;
    toolbar.source(async () => {
      if (layer) {
        view.dispose();
        layer.remove();
        layer = undefined;
        options.activate(original);
        return;
      }
      const overlay = document.createElement("section");
      overlay.className = "layer sheet-data";
      const text = await (await VIEWS.lines()).openView(overlay, { ...options, data: undefined });
      layer = stage.appendChild(overlay);
      options.activate(text);
      text.root.focus();
    });
  }
  toolbar.attach(view);
  // Office sheets and slides use a canvas, which holds no text.
  globalThis.documentText = async () => (reason ? "Shown as text: " + reason + "\n" : "") + (await view.text());
  // For answers to a passage: what is chosen, where it stands and where it is drawn, as far as the view can say.
  globalThis.documentView = () => view;
  addEventListener("pi:zoom", ({ detail }) => view.zoom(detail));
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") return toolbar.dismiss();
    if (event.isComposing) return;
    if (event.target instanceof HTMLInputElement || event.target.isContentEditable) return;
    const command = event.ctrlKey || event.metaKey;
    if (event.key === "v" && !command && toolbar.toggleSource()) return event.preventDefault();
    else if (event.key === "/" || (command && event.key === "f")) toolbar.startFind();
    else if (event.key === "g") toolbar.jump();
    else if (event.key === "o" && !command) toolbar.contents();
    else if (Object.hasOwn(KEYS, event.key)) view.zoom(KEYS[event.key]);
    else return;
    event.preventDefault();
  });
  takeKeys();
  visible.resolve();
  await view.settled;
  if (document.activeElement === document.body) takeKeys();
}

/** The arrow and page keys scroll whatever has the focus. */
function takeKeys() {
  const scroller =
    stage.querySelector(".layer:last-child .scroller") ??
    stage.querySelector(".scroller") ??
    [stage, ...stage.querySelectorAll("*")].find((node) => /auto|scroll/.test(getComputedStyle(node).overflowY));
  const target = scroller ?? stage;
  target.tabIndex = 0;
  target.focus({ preventScroll: true });
}

/** Pi waits for this before it takes a picture of the page for the model. */
globalThis.documentReady = ready.promise;
globalThis.documentVisible = Promise.race([visible.promise, ready.promise]);
show().catch(giveUp).then(ready.resolve);

/** The engines name what they stumbled over in the bytes. The user wants to know what is wrong with the file. */
const DAMAGED = /\bzip\b|invalid pdf|corrupt|malformed|unexpected end/i;

function reasonFor(error) {
  if (Number(size) === 0) return "The file is empty.";
  const said = error.message ?? String(error);
  return DAMAGED.test(said) ? "It is damaged, incomplete or not what its name says." : said;
}

async function giveUp(error) {
  // Text documents can be read in a plainer way where the system knows one.
  if (reader === "word" && (await fetch("/.pi/converted")).ok) {
    location.replace("/.pi/converted");
    return;
  }
  globalThis.documentText = undefined;
  console.error(error);
  say(stage, `${name} cannot be shown here.`, reasonFor(error));
}
