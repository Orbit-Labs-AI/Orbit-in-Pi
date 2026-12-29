import { node } from "./view.mjs";

/** About as wide as the letters most sheets are written in, as high as a line of them, and what a cell keeps free. */
const CELL = { font: "15px Arial, sans-serif", line: 18, edges: 8 };

/** A strip below a table that says all of the chosen cell, where its column has no room for that. */
export class WholeValue {
  #strip = node("aside", "whole-value");
  #value = node("div");
  #above;
  #measure;

  /** `above` is what the strip takes its room from, so that nothing hides behind it. */
  constructor(above) {
    this.#strip.hidden = true;
    const close = node("button");
    close.title = close.ariaLabel = "Close full value";
    close.onclick = () => this.hide();
    this.#strip.append(this.#value, close);
    this.follow(above);
    new ResizeObserver(() => this.#fit()).observe(this.#strip);
  }

  follow(above) {
    this.#above = above;
    above.after(this.#strip);
    this.#fit();
  }

  show(name, text) {
    this.#value.replaceChildren(node("b", "", name), text);
    this.#value.scrollTop = 0;
    this.#strip.hidden = false;
    this.#fit();
  }

  /** A sheet draws its own letters on a canvas; the enclosing cell alone is measurable. */
  showCell(name, cell, box, scale) {
    this.#measure ??= document.createElement("canvas").getContext("2d");
    this.#measure.font = CELL.font;
    const room = Math.max(1, box.width / scale - CELL.edges);
    let lines = 0;
    for (const line of cell.displayText.split("\n"))
      lines += Math.max(1, Math.ceil(this.#measure.measureText(line).width / room));
    const fits = lines <= Math.max(1, box.height / scale / CELL.line);
    const isRounded = typeof cell.value === "number" && /\dE[+-]?\d/i.test(cell.displayText);
    if (fits && !isRounded) this.hide();
    else this.show(name, isRounded ? String(cell.value) : cell.displayText);
  }

  hide() {
    this.#strip.hidden = true;
    this.#fit();
  }

  #fit() {
    this.#above.style.bottom = this.#strip.offsetHeight + "px";
  }
}
