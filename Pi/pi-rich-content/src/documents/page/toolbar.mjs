/**
 * What every format's view offers, so the toolbar, the keys and Pi's own zoom buttons work alike for all of them.
 *
 * @typedef {object} View
 * @property {{ at: number, of: number } | undefined} place the page or slide on top; undefined for a sheet
 * @property {string} [unit]
 * @property {() => { title: string, go: () => void }[]} [parts]
 * @property {(cell: string) => void} [cell]
 * @property {number} scale
 * @property {{ at: number, of: number } | undefined} matches
 * @property {{ text: string, title: string } | undefined} [note] a word about the document that is not in the document
 * @property {Promise<void> | undefined} [settled] when the document will not change any more by itself
 * @property {(steps: number) => void} zoom steps in or out, or back to the best fit with 0
 * @property {(page: number) => void} goTo
 * @property {() => Promise<string>} text the beginning of the document, for a model that sees no pictures
 * @property {() => string | undefined} [selection] what the user selected, where the text of the page is not it
 * @property {(text: string, back: boolean) => void} find the next match; an empty text ends the search
 */

const make = (parent, tag, properties = {}) =>
  parent.appendChild(Object.assign(document.createElement(tag), properties));

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function pageParts(view) {
  const total = view.place.of;
  const step = Math.max(1, Math.ceil(total / 200));
  return Array.from({ length: Math.ceil(total / step) }, (_, i) => ({
    title: (view.unit ?? "Page") + " " + (i * step + 1),
    go: () => view.goTo(i * step + 1),
  }));
}

/** The bar above a document: where one is, how large it is, and what one looks for. */
export class Toolbar {
  /** @type {View | undefined} */
  #view;
  #bar;
  #pages;
  #parts;
  #list;
  #at;
  #of;
  #scale;
  #note;
  #query;
  #found;
  #open = false;

  #focus;
  #source;
  constructor(bar, focus) {
    this.#focus = focus;
    this.#bar = bar;
    this.#parts = this.#button(bar, "☰", "Contents", () => this.contents());
    this.#parts.hidden = true;
    this.#list = make(document.body, "nav", { className: "index", ariaLabel: "Contents", hidden: true });
    document.addEventListener("pointerdown", ({ target }) => {
      if (target !== this.#parts && !this.#list.contains(target)) this.#showList(false);
    });
    this.#pages = make(bar, "div", { className: "group", hidden: true });
    this.#button(this.#pages, "‹", "Previous page", () => this.#turn(-1));
    this.#at = make(this.#pages, "input", { className: "at", inputMode: "numeric", ariaLabel: "Page" });
    this.#of = make(this.#pages, "span", { className: "of" });
    this.#button(this.#pages, "›", "Next page", () => this.#turn(1));
    this.#at.addEventListener("focus", () => this.#at.select());
    this.#at.addEventListener("keydown", (event) => {
      if (event.key === "Enter") this.#at.blur();
    });
    this.#at.addEventListener("change", () => {
      const value = this.#at.value.trim().toUpperCase();
      if (this.#view.cell && /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(value)) this.#view.cell(value);
      else if (/^\d+$/.test(value) && this.#view.place) this.#go(Number(value));
      this.update();
    });
    const zoom = make(bar, "div", { className: "group" });
    this.#button(zoom, "−", "Smaller", () => this.#view?.zoom(-1));
    this.#scale = this.#button(zoom, "", "Reset zoom", () => this.#view?.zoom(0));
    this.#scale.className = "scale";
    this.#button(zoom, "+", "Larger", () => this.#view?.zoom(1));
    this.#note = make(bar, "span", { className: "note", hidden: true });
    this.#button(bar, "Find", "Find", () => this.startFind()).className = "toggle";
    const find = make(bar, "form", { className: "group find" });
    this.#query = make(find, "input", { type: "search", placeholder: "Find", ariaLabel: "Find" });
    this.#found = make(find, "output");
    this.#button(find, "↑", "Previous match", () => this.#find(true));
    this.#button(find, "↓", "Next match", () => this.#find(false));
    this.#button(find, "×", "End the search", () => this.#endFind()).className = "done";
    find.addEventListener("submit", (event) => event.preventDefault());
    this.#query.addEventListener("focus", () => {
      this.#bar.dataset.finding = "";
      this.#notify();
    });
    this.#query.addEventListener("input", () => this.#find(false));
    this.#query.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) this.#find(event.shiftKey);
    });
  }

  source(run) {
    this.#source = this.#button(this.#bar, "Source", "Show source (v)", async () => {
      this.#source.disabled = true;
      try {
        await run();
        const raw = this.#source.textContent === "Source";
        this.#source.textContent = raw ? "Preview" : "Source";
        this.#source.title = raw ? "Show preview (v)" : "Show source (v)";
      } catch (error) {
        this.#note.hidden = false;
        this.#note.textContent = error.message;
        console.error(error);
      } finally {
        this.#source.disabled = false;
      }
    });
    this.#source.className = "switch-source";
  }

  toggleSource() {
    this.#source?.click();
    return !!this.#source;
  }

  attach(view) {
    this.#view = view;
    this.#query.value = "";
    this.#at.value = "";
    this.#at.ariaLabel = view.cell ? "Cell" : (view.unit ?? "Page");
    this.#at.title = view.cell ? "Go to cell (A1)" : "Go to " + this.#at.ariaLabel.toLowerCase();
    this.#at.inputMode = view.cell ? "text" : "numeric";
    this.#at.placeholder = view.cell ? "A1" : "";
    this.#of.hidden = !!view.cell;
    this.#showList(false);
    for (const button of this.#pages.querySelectorAll("button")) button.hidden = !!view.cell;
    this.update();
  }

  contents() {
    if (this.#parts.hidden) return;
    const list = this.#list;
    if (!list.hidden) return this.#showList(false);
    list.replaceChildren();
    const parts = this.#view.parts?.() ?? pageParts(this.#view);
    for (const { title, go } of parts)
      this.#button(list, title, title, () => {
        this.#showList(false);
        go();
      });
    this.#showList(true);
    list.firstChild?.focus();
  }

  jump() {
    if (!this.#pages.hidden) this.#at.focus();
  }

  dismiss() {
    if (!this.#list.hidden) {
      this.#showList(false);
      if ("finding" in this.#bar.dataset) return this.#query.focus();
    } else if ("finding" in this.#bar.dataset) this.#endFind();
    this.#focus();
  }

  startFind() {
    this.#showList(false);
    this.#bar.dataset.finding = "";
    this.#query.focus();
    this.#query.select();
  }

  update() {
    const view = this.#view;
    if (!view) return;
    const { place, matches, note } = view;
    this.#pages.hidden = !view.cell && (!place || place.of < 2);
    this.#parts.hidden = !view.parts && (!place || !Number.isFinite(place.of) || place.of < 2);
    if (view.cell) this.#at.style.width = "7ch";
    if (place && !view.cell && document.activeElement !== this.#at) this.#at.value = String(place.at);
    if (place && !view.cell) {
      this.#at.style.width = `${String(place.of).length + 2}ch`;
      setText(this.#of, `/ ${place.of === Infinity ? "…" : place.of}`);
    }
    setText(this.#scale, `${Math.round(view.scale * 100)}%`);
    this.#note.hidden = !note;
    if (note) Object.assign(this.#note, { textContent: note.text, title: note.title });
    setText(this.#found, matches ? `${matches.at}/${matches.of}` : "");
    this.#query.ariaInvalid = String(matches?.of === 0);
  }

  #button(parent, label, title, run) {
    const button = make(parent, "button", { type: "button", textContent: label, title });
    button.addEventListener("click", run);
    return button;
  }

  #go(page) {
    this.#view?.goTo(Math.max(1, Math.min(this.#view.place?.of ?? 1, page)));
    this.#at.blur();
  }

  #turn(by) {
    this.#go((this.#view?.place?.at ?? 1) + by);
  }

  #find(back) {
    this.#view?.find(this.#query.value, back);
  }

  #showList(visible) {
    if (this.#list.hidden === !visible) return;
    this.#list.hidden = !visible;
    this.#notify();
  }

  #notify() {
    const open = !this.#list.hidden || "finding" in this.#bar.dataset;
    if (this.#open === open) return;
    this.#open = open;
    dispatchEvent(new CustomEvent("pi:toolbar", { detail: open }));
  }

  #endFind() {
    delete this.#bar.dataset.finding;
    this.#notify();
    this.#query.value = "";
    this.#find(false);
  }
}
