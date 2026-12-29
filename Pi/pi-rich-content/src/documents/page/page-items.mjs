/** What lies on a page is read from what is drawn of it, and kept for as long as that is the same. */
export class PageItems {
  #read;
  #known = new Map();

  constructor(read) {
    this.#read = read;
  }

  /** Undefined for a page that was never drawn. `layer` holds its words, and `more` is what else is known of it by now. */
  of(page, element, layer = element, more = undefined) {
    const known = this.#known.get(page);
    if (!layer) return known?.items;
    const { childElementCount: count, firstElementChild: first } = layer;
    if (known?.first === first && known.count === count && known.more === more) return known.items;
    const items = this.#read(element, layer, more);
    this.#known.set(page, { count, first, items, more });
    return items;
  }
}

/** The place of some nodes in their page, in parts of its size. */
export function boxOf(page, nodes) {
  const own = page.getBoundingClientRect();
  const boxes = nodes.map((node) => node.getBoundingClientRect());
  const across = (at) => (at - own.left) / own.width;
  const down = (at) => (at - own.top) / own.height;
  return [
    across(Math.min(...boxes.map(({ left }) => left))),
    down(Math.min(...boxes.map(({ top }) => top))),
    across(Math.max(...boxes.map(({ right }) => right))),
    down(Math.max(...boxes.map(({ bottom }) => bottom))),
  ];
}

export function scrollerOf(element) {
  for (let node = element; node; node = node.parentElement)
    if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  return element;
}

export const pageAt = (pages, { x, y }) =>
  [...pages].find((page) => {
    const { bottom, left, right, top } = page.getBoundingClientRect();
    return x >= left && x < right && y >= top && y < bottom;
  });
