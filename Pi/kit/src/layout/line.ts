import { cellWidth } from "./cells.ts";

export type Act = () => void;

/** A row of the screen. What can be clicked in it is written down as it is drawn, so both are always in one place. */
export class Line {
  #text = "";
  #width = 0;
  #whole: Act | undefined;
  readonly #spots: { readonly from: number; readonly to: number; readonly act: Act }[] = [];

  constructor(text = "", act?: Act) {
    this.#whole = act;
    if (text) this.add(text);
  }

  get text(): string {
    return this.#text;
  }

  get width(): number {
    return this.#width;
  }

  add(part: string | Line, act?: Act): this {
    const from = this.#width;
    const [text, width] = typeof part === "string" ? [part, cellWidth(part)] : [part.#text, part.#width];
    this.#text += text;
    this.#width += width;
    if (typeof part !== "string") {
      for (const spot of part.#spots) this.#spots.push({ ...spot, from: from + spot.from, to: from + spot.to });
      act ??= part.#whole;
    }
    if (act) this.#spots.push({ from, to: this.#width, act });
    return this;
  }

  /** The same row further to the right. */
  moved(by: number): Line {
    return new Line(" ".repeat(by), this.#whole).add(this);
  }

  /** A blank row that does the same as this one, to make its buttons higher. */
  shadow(): Line {
    const line = new Line("", this.#whole);
    line.#spots.push(...this.#spots);
    return line;
  }

  /** What a click on this column does. An act of the whole row holds for its blank end too. */
  at(column: number): Act | undefined {
    return this.#spots.find(({ from, to }) => column >= from && column < to)?.act ?? this.#whole;
  }
}
