/**
 * The marks of what is answered to in a page: colored words, frames around cells, and beside them the number of the reply,
 * which opens its comment. The page may draw them elsewhere at any moment, so they are looked for again when it changes.
 */
globalThis.piReplyMarks = ({ find, framed, rects }, { layer, moved, press, written }) => {
  const HIGHLIGHT = "pi-reply";
  /** A pointer in a terminal stands in the middle of a cell, which small letters and thin frames may miss. */
  const AIM = 4;
  /** What waits at the prompt. */
  let marks = [];
  let watcher;

  const visible = ({ bottom, top }) => bottom > 0 && top < innerHeight;
  const isAt = (passage, x, y) =>
    rects(passage).some(
      ({ bottom, left, right, top }) => x >= left - AIM && x <= right + AIM && y >= top - AIM && y <= bottom + AIM,
    );
  /** Such a dialog, or a part that fills the screen, makes everything outside of it dead, and lies over it. */
  const modal = () => [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.fullscreenElement;

  // Text is colored in the page itself, where the styles of a shadow do not reach.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    ::highlight(${HIGHLIGHT}) { background-color: light-dark(#375bd238, #8caaff40); text-decoration: underline 2px light-dark(#375bd2, #8caaff); }
    .row-list :is(.number,.side-number)::highlight(${HIGHLIGHT}) { background-color: transparent; text-decoration: none; }
  `);
  const color = (ranges) => {
    if (ranges.length) CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
    else CSS.highlights.delete(HIGHLIGHT);
  };

  /** What waits at the prompt, and what is written about if that is not among it. */
  const shown = () => {
    const about = written();
    const known = !about || marks.some(({ anchor, id }) => id === about.id && anchor === about.anchor);
    return known ? marks : [about, ...marks];
  };

  /** The keyboard stays on the passage that had it, even within a reply to several. */
  const numbered = new WeakMap();
  const shows = (button, wanted) => {
    const mark = numbered.get(button);
    return mark?.id === wanted.id && mark.anchor === wanted.anchor && mark.text === wanted.text;
  };
  const refocus = (element) => {
    const wanted = numbered.get(element);
    const target = wanted ? [...layer().children].find((button) => shows(button, wanted)) : element;
    target?.focus?.({ preventScroll: true });
  };

  /** Two passages can end in the very same letter. Use the nearest gap on the same line for the next number. */
  const cornerOf = ({ top, right }, id, taken) => {
    top = Math.max(11, Math.min(innerHeight - 5, top));
    // Space for the #, the padding and the hit area around a button, then its digits.
    const width = 24 + String(id).length * 8;
    const row = taken.filter((place) => Math.abs(place.top - top) < 16).sort((a, b) => a.left - b.left);
    let start = 0;
    let left;
    for (const gap of [...row, { left: innerWidth }]) {
      if (gap.left - start >= width) {
        const at = Math.max(start, Math.min(gap.left - width, right));
        if (left === undefined || Math.abs(right - at) < Math.abs(right - left)) left = at;
      }
      start = gap.right;
    }
    left ??= Math.max(0, Math.min(right, innerWidth - width));
    taken.push({ left, right: left + width, top });
    return { left, top };
  };

  /** Blocks and cells get frames. The number says which reply at the prompt is meant, and opens it. */
  const arrange = () => {
    const host = layer();
    if (!host) return;
    const focused = host.getRootNode().activeElement;
    const taken = [];
    let used = 0;
    // A click that began on a button ends on that same button, even if the page changed in between.
    const put = (className, place, passage) => {
      const old = host.children[used++];
      let box = old;
      if (old?.className !== className || (passage && !shows(old, passage))) {
        box = document.createElement(passage ? "button" : "div");
        box.className = className;
        if (passage) {
          box.textContent = `#${passage.id}`;
          box.ariaLabel = `Reply ${passage.id}: change the comment`;
        }
        if (old) old.replaceWith(box);
        else host.append(box);
      }
      for (const [side, px] of Object.entries(place)) box.style[side] = `${px}px`;
      return box;
    };
    const dialog = modal();
    const inReach = ({ range }) => !dialog || (range && dialog.contains(range.startContainer));
    // Read every position before writing the first one, so the page is laid out only once.
    const locations = shown()
      .filter(inReach)
      .map((passage) => ({ passage, drawn: rects(passage).filter(visible) }));
    for (const { passage, drawn } of locations) {
      if (!passage.range || framed(passage))
        for (const { bottom, left, right, top } of drawn)
          put("mark", { left, top, width: right - left, height: bottom - top });
      const last = drawn.at(-1);
      if (!last || !marks.includes(passage)) continue;
      const number = put("number", cornerOf(last, passage.id, taken), passage);
      numbered.set(number, passage);
      press(number, passage, last.right);
    }
    while (host.children.length > used) host.lastElementChild.remove();
    if (numbered.has(focused) && !host.contains(focused)) refocus(focused);
  };

  /** Looks for everything that is marked, wherever it is drawn by now, and colors it. */
  const paint = () => {
    const texts = new Map();
    const all = shown();
    const about = written();
    // The box follows its passage, also when a mark stands for it.
    for (const passage of new Set([...all, ...(about ? [about] : [])]))
      if (!passage.range || passage.range.collapsed) passage.range = find(passage, texts);
    color(all.filter((passage) => !framed(passage)).flatMap(({ range }) => range?.segments ?? range ?? []));
    arrange();
    watch();
  };

  /** A document draws its pages while one scrolls, and a page may change by itself. */
  const watch = () => {
    if (!marks.length && !written()) {
      watcher?.disconnect();
      watcher = undefined;
    } else if (!watcher && document.body) {
      let waiting = false;
      let took = 0;
      watcher = new MutationObserver(() => {
        if (waiting) return;
        waiting = true;
        const look = () => {
          const began = performance.now();
          waiting = false;
          for (const passage of [...marks, written()]) if (passage) passage.range = undefined;
          paint();
          moved();
          took = performance.now() - began;
        };
        // A large page that changes all the time is left most of its time for itself.
        setTimeout(look, Math.max(100, 10 * took));
      });
      watcher.observe(document.body, { characterData: true, childList: true, subtree: true });
    }
  };

  return {
    arrange,
    color,
    isAt,
    modal,
    paint,
    refocus,
    sheet,
    visible,
    /** The mark that is pressed there. Something else may lie over a passage. */
    at: (x, y, target) =>
      marks.findLast((passage) => isAt(passage, x, y) && (!passage.range || passage.range.intersectsNode(target))),
    /** Every passage of a reply. */
    of: (reply) => marks.filter(({ id }) => id === reply).map(({ anchor, place, text }) => ({ anchor, place, text })),
    /** The passages that wait at the prompt, each with the number and the comment of its reply. */
    set(next) {
      marks = next;
    },
  };
};
