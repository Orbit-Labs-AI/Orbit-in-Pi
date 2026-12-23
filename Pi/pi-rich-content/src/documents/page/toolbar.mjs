/**
 * What every format's view offers, so the toolbar, the keys and Pi's own zoom buttons work alike for all of them.
 *
 * @typedef {object} View
 * @property {{ at: number, of: number } | undefined} place the page or slide on top; undefined for a sheet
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

/** The bar above a document: where one is, how large it is, and what one looks for. */
export class Toolbar {
  /** @type {View | undefined} */
  #view;
  #bar;
  #pages;
  #at;
  #of;
  #scale;
  #note;
  #query;
  #found;

  constructor(bar) {
    this.#bar = bar;
    this.#pages = make(bar, "div", { className: "group", hidden: true });
    this.#button(this.#pages, "‹", "Previous page", () => this.#turn(-1));
    this.#at = make(this.#pages, "input", { className: "at", inputMode: "numeric", ariaLabel: "Page" });
    this.#of = make(this.#pages, "span", { className: "of" });
    this.#button(this.#pages, "›", "Next page", () => this.#turn(1));
    this.#at.addEventListener("focus", () => this.#at.select());
    this.#at.addEventListener("change", () => {
      const page = Number.parseInt(this.#at.value, 10);
      if (page) this.#go(page);
      else this.update();
    });
    const zoom = make(bar, "div", { className: "group" });
    this.#button(zoom, "−", "Smaller", () => this.#view?.zoom(-1));
    this.#scale = this.#button(zoom, "", "Best fit", () => this.#view?.zoom(0));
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
    this.#query.addEventListener("input", () => this.#find(false));
    this.#query.addEventListener("keydown", (event) => {
      if (event.key === "Enter") this.#find(event.shiftKey);
    });
  }

  attach(view) {
    this.#view = view;
    this.update();
  }

  startFind() {
    this.#bar.dataset.finding = "";
    this.#query.focus();
    this.#query.select();
  }

  update() {
    const view = this.#view;
    if (!view) return;
    const { place, matches, note } = view;
    this.#pages.hidden = !place || place.of < 2;
    if (place && document.activeElement !== this.#at) this.#at.value = String(place.at);
    if (place) {
      this.#at.style.width = `${String(place.of).length + 2}ch`;
      this.#of.textContent = `/ ${place.of}`;
    }
    this.#scale.textContent = `${Math.round(view.scale * 100)}%`;
    this.#note.hidden = !note;
    if (note) Object.assign(this.#note, { textContent: note.text, title: note.title });
    this.#found.textContent = matches ? `${matches.at}/${matches.of}` : "";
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

  #endFind() {
    delete this.#bar.dataset.finding;
    this.#query.value = "";
    this.#find(false);
  }
}
