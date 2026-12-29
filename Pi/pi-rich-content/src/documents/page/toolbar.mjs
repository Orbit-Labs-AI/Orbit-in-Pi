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
 * @property {() => { text: string, place: string, anchor: string } | undefined} [chosen] the cells the user selected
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

/**
 * The bar above a document: where one is, how large it is, and what one looks for. It is one row at every width: what has
 * no room goes into a menu, and the field for the search becomes a button.
 */
export class Toolbar {
  /** @type {View | undefined} */
  #view;
  #bar;
  #pages;
  #parts;
  #list;
  #at;
  #of;
  #zoom;
  #scale;
  #note;
  #more;
  #menu;
  #query;
  #found;
  /** The list that is open: the contents or the menu. */
  #shown;
  #open = false;
  /** What decides how much room the bar needs. */
  #fitted = "";

  #focus;
  #source;
  #isNeeded = false;
  constructor(bar, focus) {
    this.#focus = focus;
    this.#bar = bar;
    this.#parts = this.#button(bar, "☰", "Contents", () => this.contents());
    this.#parts.hidden = true;
    this.#list = make(document.body, "nav", { className: "index", ariaLabel: "Contents", hidden: true });
    this.#menu = make(document.body, "nav", { className: "index menu", ariaLabel: "More", hidden: true });
    document.addEventListener("pointerdown", ({ target }) => {
      if (target !== this.#parts && target !== this.#more && !this.#shown?.contains(target)) this.#show();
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
      if (this.#shown === this.#menu) this.dismiss();
      this.update();
    });
    const zoom = (this.#zoom = make(bar, "div", { className: "group" }));
    this.#button(zoom, "−", "Smaller", () => this.#view?.zoom(-1));
    this.#scale = this.#button(zoom, "", "Reset zoom", () => this.#view?.zoom(0));
    this.#scale.className = "scale";
    this.#button(zoom, "+", "Larger", () => this.#view?.zoom(1));
    this.#note = make(bar, "span", { className: "note", hidden: true });
    this.#button(bar, "Find", "Find", () => this.startFind()).className = "toggle";
    this.#more = this.#button(bar, "⋯", "More (m)", () => this.more());
    this.#more.hidden = true;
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
    new ResizeObserver(() => this.#fit()).observe(bar);
  }

  /**
   * A button between two ways to see the document. `run` changes from one to the other, and the button names the other.
   * One that is `needed` stays in the bar longer than the pages and the zoom. Gives what does the same by itself.
   */
  source(run, [first, second], needed) {
    const name = (label) =>
      Object.assign(this.#source, { textContent: label, title: `Show the ${label.toLowerCase()} (v)` });
    this.#isNeeded = needed;
    const change = async (byUser) => {
      this.#source.disabled = true;
      this.#show();
      try {
        await run(byUser);
        name(this.#source.textContent === first ? second : first);
      } catch (error) {
        this.#note.hidden = false;
        this.#note.textContent = error.message;
        console.error(error);
      } finally {
        this.#source.disabled = false;
        this.#fit();
      }
    };
    this.#source = this.#button(this.#bar, "", "", () => change(true));
    name(first);
    this.#source.className = "switch-source";
    return change;
  }

  get busy() {
    return this.#open || this.#source?.disabled;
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
    this.#show();
    for (const button of this.#pages.querySelectorAll("button")) button.hidden = !!view.cell;
    this.update();
  }

  contents() {
    if (this.#parts.hidden) return;
    const list = this.#list;
    if (!list.hidden) return this.#show();
    list.replaceChildren();
    const parts = this.#view.parts?.() ?? pageParts(this.#view);
    for (const { title, go } of parts)
      this.#button(list, title, title, () => {
        this.#show();
        go();
      });
    this.#show(list);
    list.firstChild?.focus();
  }

  more() {
    if (this.#more.hidden) return;
    this.#show(this.#shown === this.#menu ? undefined : this.#menu);
    if (this.#shown) this.#menu.querySelector("button")?.focus();
  }

  jump() {
    if (this.#pages.hidden) return;
    this.#show(this.#menu.contains(this.#at) ? this.#menu : undefined);
    this.#at.focus();
  }

  dismiss() {
    if (this.#shown) {
      this.#show();
      if ("finding" in this.#bar.dataset) return this.#query.focus();
    } else if ("finding" in this.#bar.dataset) this.#endFind();
    this.#focus();
  }

  startFind() {
    this.#show();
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
    const needs = [this.#pages.hidden, this.#parts.hidden, this.#of.textContent.length, note?.text].join();
    if (needs !== this.#fitted) this.#fit();
    this.#fitted = needs;
  }

  /** Moves into the menu what has no room, what is needed least first, and back when there is some again. */
  #fit() {
    const [bar, menu] = [this.#bar, this.#menu];
    if (!bar.clientWidth) return;
    const isTight = () => bar.scrollWidth > bar.clientWidth;
    if ("finding" in bar.dataset) {
      if (isTight()) bar.dataset.narrow = "";
      return;
    }
    const last = this.#isNeeded ? [this.#zoom, this.#pages, this.#source] : [this.#source, this.#zoom];
    const parts = [this.#note, ...last].filter((part) => part && !part.hidden);
    const focused = document.activeElement;
    for (const part of [this.#pages, this.#zoom, this.#note, this.#source])
      if (part && part.parentElement !== bar) bar.insertBefore(part, bar.querySelector(".toggle"));
    delete bar.dataset.narrow;
    delete bar.dataset.tight;
    this.#more.hidden = true;
    if (isTight()) bar.dataset.narrow = "";
    for (const part of parts) {
      if (!isTight()) break;
      this.#more.hidden = false;
      menu.prepend(part);
    }
    if (isTight()) bar.dataset.tight = "";
    if (this.#more.hidden && this.#shown === menu) this.#show();
    if (focused !== document.activeElement && focused?.isConnected) focused.focus();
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

  /** Opens a list in place of the one that is open, or closes that. */
  #show(list) {
    if (this.#shown === list) return;
    if (this.#shown) this.#shown.hidden = true;
    this.#shown = list;
    if (list) list.hidden = false;
    this.#notify();
  }

  #notify() {
    const open = !!this.#shown || "finding" in this.#bar.dataset;
    if (this.#open === open) return;
    this.#open = open;
    dispatchEvent(new CustomEvent("pi:toolbar", { detail: open }));
  }

  #endFind() {
    delete this.#bar.dataset.finding;
    this.#notify();
    this.#fit();
    this.#query.value = "";
    this.#find(false);
  }
}
