const UNEVEN = /[^\x20-\x7e]/;

/**
 * The lines a text takes where so many digits fit into one and it may break anywhere. Never fewer than Chrome draws: how
 * wide a letter outside of the font is depends on the font that has it.
 */
export function linesFor(text, room) {
  if (!UNEVEN.test(text)) return Math.max(1, Math.ceil(text.length / room));
  let cells = 0;
  for (const letter of text) {
    const code = letter.codePointAt(0);
    cells += code === 9 ? 4 : code < 0x1100 ? 1 : code > 0xffff ? 3 : 2;
  }
  return Math.max(1, Math.ceil(cells / Math.max(1, room - 2)));
}

/** Where rows of different heights stand, counted in lines. */
export class Stack {
  #tops;
  #count;

  constructor(count, linesOf) {
    this.#count = count;
    if (!linesOf) return;
    this.#tops = new Uint32Array(count + 1);
    for (let i = 0; i < count; i++) this.#tops[i + 1] = this.#tops[i] + linesOf(i);
  }

  /** The lines above a row, or above the end. */
  above(position) {
    const row = Math.min(position, this.#count);
    return this.#tops ? this.#tops[row] : row;
  }

  /** The row that has this line. */
  at(line) {
    let [low, high] = [0, Math.max(0, this.#count - 1)];
    if (!this.#tops) return Math.max(low, Math.min(line, high));
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.#tops[middle] <= line) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}
