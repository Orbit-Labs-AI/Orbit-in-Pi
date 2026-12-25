/** What the user selected in a page, where that stands, and how to find it again once the page was drawn anew or changed. */
globalThis.piPassages = () => {
  /** In the page, but not in what it says: numbers of lines, our labels, the copy of a formula for screen readers. */
  const SILENT = [
    "script,style,noscript,template,textarea,select,.katex-mathml",
    ".row-list .number,.row-list .side-number,.article .block-label,.article figcaption",
  ].join();
  /** Documents draw only what is near the view, so a passage is known by the pages, slides, cells or rows it is in. */
  const PARTS = [
    { selector: "[data-page-number]", key: "pageNumber", name: "page", first: 0 },
    { selector: "[data-page-index]", key: "pageIndex", name: "page", first: 1 },
    { selector: "[data-slide-index]", key: "slideIndex", name: "slide", first: 1 },
    { selector: ".row-list > [data-index]", key: "index", first: 1 },
    { selector: "[data-cell]", key: "cell", name: "cell", first: 1 },
  ];
  const ROWS = 3;
  /** So many letters around a passage are enough to say where it stands. */
  const NEAR = 1500;
  const revision = () => document.body.dataset.revision;
  const elementOf = (node) => (node instanceof Element ? node : node?.parentElement);
  const squeeze = (text) => text.replace(/\s+/g, "");
  /** What the reader of a document knows and its page does not show. An ordinary page has none. */
  const view = () => globalThis.documentView?.();
  /** The document without the reader's own toolbar, and of two views the one in front; or the whole of an ordinary page. */
  const whole = () => view()?.root ?? (view() && document.querySelector("#stage")) ?? document.body;

  /** What a node is only a part of, and what that stands for; undefined for text of its own. */
  const wholeOf = (parent) => {
    const element = parent.closest(".katex");
    if (!element) return;
    const source = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    const mark = element.closest(".katex-display") ? "$$" : "$";
    return source === undefined ? undefined : { node: element, says: `${mark}${source}${mark}` };
  };

  /** Whether one can see and select the text in an element; asked once for all that is in it. */
  const visibly = () => {
    const known = new Map();
    return (element) => {
      if (!known.has(element))
        known.set(
          element,
          !element.closest(SILENT) &&
            element.checkVisibility({ visibilityProperty: true }) &&
            getComputedStyle(element).userSelect !== "none",
        );
      return known.get(element);
    };
  };

  const textOf = (scopes) => {
    const [pieces, starts] = [[], []];
    const visible = visibly();
    let text = "";
    for (const scope of scopes) {
      starts.push(text.length);
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const { parentElement: parent } = node;
        const breaks = node.localName === "br";
        if ((node.nodeType !== 3 && !breaks) || !visible(parent)) continue;
        const part = breaks ? { node, says: "\n" } : (wholeOf(parent) ?? { node });
        if (part.node === pieces.at(-1)?.node) continue;
        const own = squeeze(part.says ?? node.data);
        pieces.push({ ...part, from: text.length, to: text.length + own.length });
        text += own;
      }
    }
    return { pieces, starts, text };
  };

  /** The place in a node before which so many characters stand. */
  const offsetIn = ({ data }, count) => {
    let at = 0;
    for (let left = count; at < data.length; at++) if (!/\s/.test(data[at]) && left-- === 0) break;
    return at;
  };

  const rangeOf = ({ pieces }, from, to) => {
    const first = pieces.find((piece) => piece.to > from);
    const last = pieces.find((piece) => piece.to >= to);
    if (!first || !last || from >= to) return undefined;
    const range = new Range();
    if (first.says === undefined) range.setStart(first.node, offsetIn(first.node, from - first.from));
    else range.setStartBefore(first.node);
    if (last.says === undefined) range.setEnd(last.node, offsetIn(last.node, to - last.from - 1) + 1);
    else range.setEndAfter(last.node);
    return range;
  };

  /** How many letters stand before one end of a selection. What it cuts through counts as selected. */
  const countTo = ({ pieces }, container, offset, end) => {
    const place = new Range();
    place.setStart(container, offset);
    let [low, high] = [0, pieces.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (place.comparePoint(pieces[middle].node, 0) > 0) high = middle;
      else low = middle + 1;
    }
    const piece = pieces[low - 1];
    if (!piece) return 0;
    if (piece.node === container && piece.says === undefined)
      return piece.from + squeeze(container.data.slice(0, offset)).length;
    return !end && piece.node.contains(container) ? piece.from : piece.to;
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
    if (inside && element.parentElement) return lineOf(element.parentElement);
    const cell = element.closest("td,th");
    return { key: element, row: cell?.parentElement, cell: cell?.cellIndex, gap: /^(?:P|H\d)$/.test(element.tagName) };
  };

  /** What stands between two lines: a tab for each cell, also for those without any text, and line breaks elsewhere. */
  const between = (one, other) => {
    const sameRow = one.row === other.row;
    if (!other.row || (sameRow && one.cell === other.cell)) return one.gap ? "\n\n" : "\n";
    return sameRow ? "\t".repeat(Math.max(1, other.cell - one.cell)) : "\n" + "\t".repeat(other.cell);
  };

  /**
   * Some of the text as one reads it, for Copy and for a reply: its lines and cells, and each formula as it was written.
   * The browser's own copy has a formula three times, and loses blank cells at the beginning of a row.
   */
  const written = ({ pieces }, from, to) => {
    let text = "";
    let line;
    let space = false;
    for (const { from: start, node, says, to: end } of pieces) {
      if (end <= from || start >= to) continue;
      const parent = says === undefined ? node.parentElement : node;
      const literal = says === undefined && getComputedStyle(parent).whiteSpace.startsWith("pre");
      let said =
        says ??
        node.data.slice(
          from > start ? offsetIn(node, from - start) : 0,
          to < end ? offsetIn(node, to - start - 1) + 1 : undefined,
        );
      if (says === undefined && !literal) said = said.replace(/\s+/g, " ");
      if (said === " " && !literal) {
        space = true;
        continue;
      }
      const own = lineOf(node.localName === "br" ? node.parentElement : parent);
      if (line && own.key !== line.key) text = text.trimEnd() + between(line, own);
      else if (space && text) text += " ";
      if (!literal && says === undefined && (!text || /\s$/.test(text))) said = said.trimStart();
      line = own;
      space = false;
      text += said;
    }
    return text.trimEnd();
  };

  /** Tells whether a text is still the same: one above the limit reaches the prompt without its middle. */
  const seal = (text) => {
    let hash = text.length;
    for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
    return hash;
  };

  /** The parts of one kind that are drawn now. */
  const drawnParts = (kind) => [...whole().querySelectorAll(PARTS[kind].selector)];
  /** Of a large file only a part is read, whose rows count from its offset. */
  const numberOf = (kind, element) => Number(element.dataset[PARTS[kind].key]) + (view()?.offset ?? 0);
  const kindOf = (node) => (view() ? PARTS.findIndex(({ selector }) => elementOf(node)?.closest(selector)) : -1);

  function selectedText() {
    const selection = getSelection();
    if (!selection?.rangeCount) return;
    // Of a selection in a shadow tree the page gets to know only the text.
    if (selection.isCollapsed) return String(selection).trim() ? { text: String(selection) } : undefined;
    const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0);
    const kind = kindOf(startContainer);
    const parts = kind < 0 ? [whole()] : drawnParts(kind);
    const known = textOf(parts);
    const from = countTo(known, startContainer, startOffset, false),
      to = countTo(known, endContainer, endOffset, true);
    const range = rangeOf(known, from, to);
    if (!range) return;
    const words = written(known, from, to);
    const code = startContainer.nodeType === 3 && getComputedStyle(startContainer.parentElement).whiteSpace;
    const indent = code && code.startsWith("pre") ? /^[^\S\n]*/.exec(startContainer.data.slice(startOffset))[0] : "";
    const [a, b] = [from, to - 1].map((at) => known.starts.findLastIndex((start) => start <= at));
    const [first, last] = [a, b].map((i) => (kind < 0 ? 0 : numberOf(kind, parts[i])));
    const [start, end] = [known.starts[a], known.starts[b + 1] ?? known.text.length];
    const near = Math.max(start, from - NEAR);
    const lines = written(known, near, Math.min(end, to + NEAR));
    const other = among(lines, from - near, words, known.text.slice(start, end), from - start);
    const { first: one, name } = PARTS[kind] ?? {};
    const part = name && (last > first ? `${name}s ${first + one}–${last + one}` : `${name} ${first + one}`);
    return {
      range,
      text: view()?.selection?.() ?? indent + words,
      place: [part, other].filter(Boolean).join(", "),
      anchor: JSON.stringify([
        kind,
        first,
        from - start,
        last,
        to - known.starts[b],
        revision(),
        other !== undefined,
        seal(words),
      ]),
    };
  }

  const locate = ({ anchor }) => (anchor === undefined ? [] : JSON.parse(anchor));
  const valid = (place) => place.revision === undefined || place.revision === revision();

  function find({ anchor, text }, texts = new Map()) {
    const place = locate({ anchor });
    if (!Array.isArray(place)) return;
    const [kind = -1, first = 0, from = 0, last = 0, to = 0, version, side, sealed] = place;
    if (kind === ROWS) {
      const list = view();
      if (!list?.between || version !== revision()) return;
      return rowRange(
        list,
        { index: first - list.offset, offset: from },
        { index: last - list.offset, offset: to },
        side,
      );
    }
    if (!texts.has(kind)) {
      const parts = kind < 0 ? [whole()] : drawnParts(kind);
      texts.set(kind, { ...textOf(parts), numbers: parts.map((part) => (kind < 0 ? 0 : numberOf(kind, part))) });
    }
    const known = texts.get(kind);
    const same = (a, b) =>
      sealed === undefined || seal(written(known, a, b)) === sealed ? rangeOf(known, a, b) : undefined;
    const [one, other] = [first, last].map((number) => known.starts[known.numbers.indexOf(number)]);
    const there = one <= other ? same(one + from, other + to) : undefined;
    // Only in an article can a passage have moved, and only one that stood there once is still the same.
    if (there || kind >= 0 || side) return there;
    const letters = squeeze(text);
    const at = known.text.indexOf(letters);
    return letters && at >= 0 && at === known.text.lastIndexOf(letters) ? same(at, at + letters.length) : undefined;
  }

  function rowRange(list, a, b, side) {
    const parts = drawnParts(ROWS).filter((el) => +el.dataset.index >= a.index && +el.dataset.index <= b.index);
    const ranges = [];
    for (const part of parts) {
      const i = +part.dataset.index;
      const row = list.rows[i];
      const target = side ? part.querySelector(side === "right" ? ".after .value" : ".before .value") : part;
      if (!target || !row) continue;
      const before = side === "right" ? (row.left?.text.length ?? 0) + 1 : 0;
      const known = textOf([target]);
      const offset = (point) => squeeze(row.text.slice(before, point.offset)).length;
      const range = rangeOf(known, i === a.index ? offset(a) : 0, i === b.index ? offset(b) : known.text.length);
      if (range) ranges.push(range);
    }
    const [range] = ranges;
    if (range) {
      if (side) range.segments = ranges;
      else range.setEnd(ranges.at(-1).endContainer, ranges.at(-1).endOffset);
      range.rows = [a, b];
    }
    return range;
  }

  function selectedRows(list) {
    const ends = list.ends;
    if (!ends) return;
    let [a, b] = ends;
    const line = (i) => list.rows[i].text;
    while (a.index < b.index && a.offset === line(a.index).length) a = { index: a.index + 1, offset: 0 };
    while (a.index < b.index && !b.offset) b = { index: b.index - 1, offset: line(b.index - 1).length };
    const text = list.between(a, b);
    if (!text.trim()) return;
    const side = list.sideOf?.(a, b);
    const anchor = JSON.stringify([
      ROWS,
      a.index + list.offset,
      a.offset,
      b.index + list.offset,
      b.offset,
      revision(),
      side,
    ]);
    return { text, place: list.nameOf(a, b), anchor, range: rowRange(list, a, b, side) };
  }

  function selected() {
    const shown = view();
    const cells = shown?.chosen?.();
    if (cells) return { ...cells, anchor: JSON.stringify({ ...locate(cells), revision: revision() }) };
    return shown?.between ? selectedRows(shown) : selectedText();
  }

  return {
    find,
    selected,
    approach(passage) {
      const shown = view();
      if (!shown && globalThis.documentReady) return false;
      const place = locate(passage);
      if (!Array.isArray(place)) {
        if (valid(place)) shown?.choose?.(place);
      } else {
        const [kind, first] = place;
        if (kind >= 0 && (kind === ROWS) === "between" in (shown ?? {})) shown?.goTo?.(first + PARTS[kind].first);
      }
      return true;
    },
    rects({ anchor, range }) {
      if (range) return (range.segments ?? [range]).flatMap((part) => [...part.getClientRects()]);
      const place = locate({ anchor });
      return valid(place) ? (view()?.rects?.(place) ?? []) : [];
    },
  };
};
