export const node = (tag, className = "", textContent = "") =>
  Object.assign(document.createElement(tag), { className, textContent });

export async function bytes(source, start, end) {
  const response = await fetch(source, start === undefined ? {} : { headers: { Range: `bytes=${start}-${end - 1}` } });
  if (!response.ok) throw new Error(await response.text());
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (start !== undefined && (response.status !== 206 || buffer.length !== end - start))
    throw new Error("The file changed. Reload it.");
  return buffer;
}

export function decode(buffer) {
  if (buffer[0] === 255 && buffer[1] === 254) return new TextDecoder("utf-16le").decode(buffer);
  if (buffer[0] === 254 && buffer[1] === 255) return new TextDecoder("utf-16be").decode(buffer);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("gb18030").decode(buffer);
  }
}

export async function sourceText(source) {
  return decode(await bytes(source));
}

export function style(file) {
  const css = Object.assign(node("link"), { rel: "stylesheet", href: new URL(file, import.meta.url).href });
  document.head.append(css);
  return new Promise((resolve, reject) => {
    css.onload = resolve;
    css.onerror = () => reject(new Error("Cannot load the reader style."));
  });
}

/** How much of a part has gone by at the upper edge of its scroller, and how far that is scrolled to the side. */
export function placeIn(root, part) {
  const { height, top } = part.getBoundingClientRect();
  return { gone: height ? (root.getBoundingClientRect().top - top) / height : 0, left: root.scrollLeft };
}

/** Goes there again. What is drawn on the way can change how tall things are, so it looks again until it stays. */
export async function goToPlace(root, find, { gone, left }) {
  const distance = () => {
    const { height, top } = find().getBoundingClientRect();
    return top + gone * height - root.getBoundingClientRect().top;
  };
  for (let tries = 0; tries < 12 && find(); tries++) {
    const off = distance();
    if (tries && Math.abs(off) < 1) break;
    root.scrollTop += off / root.currentCSSZoom;
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  root.scrollLeft = left;
}

/** The part at the upper edge of its scroller. */
export const partOnTop = (root, parts) => {
  const { top } = root.getBoundingClientRect();
  return Math.max(
    0,
    parts.findIndex((part) => part.getBoundingClientRect().bottom > top + 1),
  );
};

/** Search keeps its position until the query or the list changes. */
export class View {
  scale = 1;
  matches;
  hits = [];
  query = "";
  current = -1;

  constructor(stage, { changed, failed }) {
    this.changed = changed;
    this.failed = failed;
    this.root = node("div", "scroller");
    this.root.tabIndex = 0;
    stage.replaceChildren(this.root);
  }

  zoom(steps) {
    this.scale = steps ? Math.max(0.5, Math.min(4, this.scale * 1.2 ** steps)) : 1;
    this.resize();
    this.changed();
  }

  resize() {
    this.root.style.zoom = this.scale;
  }

  /** As it was in another window: see spot.js. */
  async goBack({ scale }) {
    if (scale === this.scale) return;
    this.scale = scale;
    this.resize();
    this.changed();
  }

  find(query, back) {
    if (query !== this.query) {
      this.query = query;
      this.hits = query ? this.search(query.toLowerCase()) : [];
      this.current = -1;
    }
    const of = this.hits.length;
    if (of) this.current = this.current < 0 ? (back ? of - 1 : 0) : (this.current + (back ? -1 : 1) + of) % of;
    this.matches = query ? { at: this.current + 1, of } : undefined;
    this.reveal(this.hits[this.current]);
    this.changed();
  }
}
