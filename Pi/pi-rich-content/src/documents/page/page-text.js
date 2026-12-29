/** What a page says between two of its places, as somebody reads it. Copy, replies and marks all build on this. */
globalThis.piPageText = () => {
  /** Nothing one reads there: the copy of a formula for screen readers, and what stands in for a part that cannot be shown. */
  const SILENT =
    ".katex-mathml,script,style,noscript,template,textarea,select,canvas,video,audio,iframe,progress,meter,defs,[inert]";
  /** What our readers write beside a document: numbers of lines, and labels. */
  const ADDED =
    ".row-list .number,.row-list .side-number,.article .block-label,.equation > figcaption,.diagram > figcaption";
  const elementOf = (node) => (node instanceof Element ? node : node?.parentElement);
  /** The element around a node; around the words of a component that is the component. */
  const around = (node) => node.parentElement ?? node.getRootNode().host;
  const squeeze = (text) => text.replace(/\s+/g, "");
  /** What the reader of a document knows and its page does not show. An ordinary page has none. */
  const view = () => globalThis.documentView?.();
  /** The document without the reader's own toolbar, and of two views the one in front; or the whole of an ordinary page. */
  const whole = () => view()?.root ?? (view() && document.querySelector("#stage")) ?? document.body;

  /** The formula a text is a part of, as it was written. */
  const formulaAround = (parent) => {
    const node = parent.closest(".katex");
    const source = node?.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    const mark = node?.closest(".katex-display") ? "$$" : "$";
    return source === undefined
      ? undefined
      : { node, parent: node, data: `${mark}${source}${mark}`, raw: true, whole: true };
  };

  /** Whether the text in an element is drawn. One without a box, as with display: contents, leaves that to its parent. */
  const drawn = (element, { contentVisibility, display }, child) => {
    if (element.localName === "details" && !element.open && child?.localName !== "summary") return false;
    if (display === "contents") {
      const parent = around(element);
      return !!parent && drawn(parent, getComputedStyle(parent), element);
    }
    // Only an element with a size of its own can hide what is in it.
    const sized = !/^(?:inline|ruby|ruby-text|(?:inline-)?table|table-(?!cell).+)$/.test(display);
    return !(sized && contentVisibility === "hidden") && element.checkVisibility();
  };

  const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
  /** How the text in an element looks, or false if one cannot see and select it; asked once for all that is in it. */
  const looks = () => {
    const silent = view() ? `${SILENT},${ADDED}` : SILENT;
    const [known, kinds] = [new Map(), new Map()];
    /** Whether an element is silent, and the heading it is in. */
    const kindOf = (element) => {
      let kind = kinds.get(element);
      if (!kind) {
        kind = element.parentElement ? kindOf(element.parentElement) : { quiet: false };
        if (HEADINGS.has(element.localName)) kind = { ...kind, heading: element };
        if (!kind.quiet && element.matches(silent)) kind = { ...kind, quiet: true };
        kinds.set(element, kind);
      }
      return kind;
    };
    return (element) => {
      let look = known.get(element);
      if (look === undefined) {
        const style = getComputedStyle(element);
        look = style.visibility === "visible" &&
          style.userSelect !== "none" &&
          !kindOf(element).quiet &&
          drawn(element, style) && {
            heading: kindOf(element).heading,
            literal: /^(?:pre|break)/.test(style.whiteSpace),
            formula: !!element.closest(".katex"),
            fills: !!element.shadowRoot || element.localName === "slot",
          };
        known.set(element, look);
      }
      return look;
    };
  };

  /** Whether a component shows something else instead of this text, or this only for want of something else. */
  const replaced = ({ assignedSlot, parentElement: parent }) =>
    parent?.shadowRoot ? !assignedSlot : parent?.localName === "slot" && parent.assignedNodes().length > 0;

  /**
   * The text of some elements in the pieces it is drawn in, and its headings. Blanks count only where a page shows them
   * all. A formula and a component are selected as a whole.
   */
  const read = (scopes) => {
    const [headings, pieces, starts] = [[], [], []];
    const lookOf = looks();
    let text = "";
    const add = (piece) => {
      piece.from = text.length;
      text += piece.literal ? piece.data : squeeze(piece.data);
      piece.to = text.length;
      pieces.push(piece);
    };
    for (const scope of scopes) {
      starts.push(text.length);
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const words = node.nodeType === 3;
        if (!words) {
          const { shadowRoot } = node;
          if (shadowRoot && lookOf(node))
            for (const piece of read([shadowRoot]).pieces) add({ ...piece, node, whole: true });
          if (node.localName !== "br") continue;
        }
        const parent = around(node);
        const look = lookOf(parent);
        if (!look || (look.fills && replaced(node))) continue;
        const { heading } = look;
        if (heading && heading !== headings.at(-1)?.element) headings.push({ element: heading, from: text.length });
        const formula = look.formula && formulaAround(parent);
        if (formula) {
          if (formula.node !== pieces.at(-1)?.node) add(formula);
        } else if (words) add({ node, parent, data: node.data, literal: look.literal });
        else add({ node, parent, data: "\n", raw: true, whole: true });
      }
    }
    return { headings, pieces, starts, text };
  };

  /** The first piece for which something holds that holds for all behind it, too. */
  const firstOf = (pieces, holds) => {
    let [low, high] = [0, pieces.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (holds(pieces[middle])) high = middle;
      else low = middle + 1;
    }
    return low;
  };

  /** The place in the node of a piece before which so much of its text stands. */
  const offsetIn = ({ data, literal }, count) => {
    if (literal) return count;
    let at = 0;
    for (let left = count; at < data.length; at++) if (!/\s/.test(data[at]) && left-- === 0) break;
    return at;
  };
  const endIn = (piece, count) => (piece.literal ? count : offsetIn(piece, count - 1) + 1);

  const rangeOf = ({ pieces }, from, to) => {
    const first = pieces[firstOf(pieces, (piece) => piece.to > from)];
    const last = pieces[firstOf(pieces, (piece) => piece.to >= to)];
    if (!first || !last || from >= to) return undefined;
    const range = new Range();
    if (first.whole) range.setStartBefore(first.node);
    else range.setStart(first.node, offsetIn(first, from - first.from));
    if (last.whole) range.setEndAfter(last.node);
    else range.setEnd(last.node, endIn(last, to - last.from));
    return range;
  };

  /** How much stands before one end of a selection. What it cuts through counts as selected. */
  const countTo = ({ pieces }, container, offset, end) => {
    const place = new Range();
    place.setStart(container, offset);
    const piece = pieces[firstOf(pieces, ({ node }) => place.comparePoint(node, 0) > 0) - 1];
    if (!piece) return 0;
    if (piece.node === container && !piece.whole)
      return piece.from + (piece.literal ? offset : squeeze(container.data.slice(0, offset)).length);
    return !end && piece.node.contains(container) ? pieces.find(({ node }) => node === piece.node).from : piece.to;
  };

  /**
   * The line a text is in, and in a table its row and the number of its cell. Words of Word and slides stand alone on the
   * page and say where they belong. What else floats or is placed by itself, such as words of a PDF, begins no line.
   */
  const lineOf = (element) => {
    const run = element.closest("[data-ooxml-selection-run]");
    if (run) {
      const { shapeId, sourcePath, sourceStoryInstance: story } = run.dataset;
      const path = sourcePath ? JSON.parse(sourcePath) : [shapeId, run.style.top];
      // A paragraph in a table is at [table, row, cell, paragraph].
      const table = path.length > 3;
      return { key: [story, ...path].join(), row: table && [story, ...path.slice(0, -2)].join(), cell: path.at(-2) };
    }
    const { display, float, position } = getComputedStyle(element);
    const inside = /^(?:inline|contents|ruby)/.test(display) || float !== "none" || /absolute|fixed/.test(position);
    if (inside && around(element)) return lineOf(around(element));
    const { cellIndex: cell = -1, parentElement: row } = element.closest("td,th") ?? {};
    return { key: element, ...(cell < 0 ? {} : { row, cell }), gap: /^(?:P|H\d)$/.test(element.tagName) };
  };

  /** What stands between two lines: a tab for each cell, also for those without any text, and line breaks elsewhere. */
  const between = (one, other) => {
    const sameRow = one.row === other.row;
    if (!other.row || (sameRow && one.cell === other.cell)) return one.gap ? "\n\n" : "\n";
    return sameRow ? "\t".repeat(Math.max(1, other.cell - one.cell)) : "\n" + "\t".repeat(other.cell);
  };

  /**
   * The text between two places as one reads it, for Copy and for a reply: its lines and cells, and each formula as it was
   * written. The browser's own copy has a formula three times, and loses blank cells at the beginning of a row.
   */
  const written = ({ pieces }, from, to) => {
    let text = "";
    let line;
    let space = false;
    for (let i = firstOf(pieces, (piece) => piece.to > from); i < pieces.length && pieces[i].from < to; i++) {
      const piece = pieces[i];
      const { data, from: start, literal, parent, to: end } = piece;
      const kept = literal || piece.raw;
      let said = data.slice(
        from > start ? offsetIn(piece, from - start) : 0,
        to < end ? endIn(piece, to - start) : undefined,
      );
      if (!kept) said = said.replace(/\s+/g, " ");
      if (said === " " && !kept) {
        space = true;
        continue;
      }
      const own = lineOf(parent);
      if (line && own.key !== line.key) text = text.trimEnd() + between(line, own);
      else if (space && text) text += " ";
      if (!kept && (!text || /\s$/.test(text))) said = said.trimStart();
      line = own;
      space = false;
      text += said;
    }
    return text.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
  };

  return { countTo, elementOf, firstOf, rangeOf, read, squeeze, view, whole, written };
};
