/** What the user selected in a page, where that stands, and how to find it again once the page was drawn anew or changed. */
globalThis.piPassages = (texts, elements) => {
  const { countTo, elementOf, firstOf, rangeOf, read, squeeze, view, whole, written } = texts;
  /**
   * Documents draw only the pages near the view, so a passage is known by the pages or slides it is in. The cells of a
   * notebook are all there and only give a passage its name.
   */
  const PARTS = {
    pageNumber: { selector: "[data-page-number]", name: "page", first: 0 },
    pageIndex: { selector: "[data-page-index]", name: "page", first: 1 },
    // The slide around its words has that mark as well.
    slideIndex: { selector: "[data-overlay=text][data-slide-index]", name: "slide", first: 1 },
    cell: { selector: "[data-cell]", name: "cell", first: 1, all: true },
  };
  const ROW = "row";
  /** So many letters around a passage are enough to say where it stands, and so many of a line to know that again. */
  const [NEAR, OF_A_LINE] = [1500, 32];
  /** As far up or down as one looks for a line that stands only there, such as a heading. */
  const LINES = 8;
  /** A line of so many bytes is a statement and means the same wherever it stands; "Revenue 45" does not. */
  const STATEMENT = 40;
  const revision = () => document.body.dataset.revision;
  /** Tells whether a text is still the same: one above the limit reaches the prompt without its middle. */
  const seal = (text) => {
    let hash = text.length;
    for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
    return hash;
  };

  const partOf = (node) => view() && Object.keys(PARTS).find((part) => elementOf(node)?.closest(PARTS[part].selector));
  const drawnParts = (part) => (part ? [...whole().querySelectorAll(PARTS[part].selector)] : [whole()]);
  const numberOf = (part, element) => (part ? Number(element.dataset[part]) : 0);

  /** The text a passage is known in: the pages it is on, or all there is where all of it is in the page. */
  const scopeOf = (known, part, a, b) => {
    const all = PARTS[part]?.all ?? !part;
    const [start, end] = all ? [0, known.text.length] : [known.starts[a], known.starts[b + 1] ?? known.text.length];
    const text = known.text.slice(start, end);
    return { known, start, end, text, sealed: seal(text) };
  };

  /** The letters of a text without its blanks, and the way back from one of them to its place. */
  const lettersOf = (text) => {
    const words = [];
    let count = 0;
    for (const { 0: word, index } of text.matchAll(/\S+/g)) {
      words.push({ index, first: count });
      count += word.length;
    }
    const backTo = (at) => {
      const { first, index } = words[firstOf(words, (word) => word.first > at) - 1];
      return index + at - first;
    };
    return { letters: squeeze(text), backTo };
  };

  /** What the lines of a passage have beside it, and the lines above and below, nearest first. */
  const linesAround = ({ end, known, start }, from, to) => {
    const words = written(known, from, to);
    const above = written(known, Math.max(start, from - NEAR), to)
      .slice(0, -words.length)
      .split("\n");
    const below = written(known, from, Math.min(end, to + NEAR))
      .slice(words.length)
      .split("\n");
    return { above: above.map(squeeze).reverse(), below: below.map(squeeze) };
  };

  /** The text right beside a passage on one side, longer with each line. */
  function* textsOf({ above, below }, side) {
    let near = "";
    for (const line of (side === "before" ? above : below).filter(Boolean).slice(0, LINES)) {
      yield side === "before" ? line.slice(-OF_A_LINE) + near : near + line.slice(0, OF_A_LINE);
      near = side === "before" ? line + near : near + line;
    }
  }

  const standsOnce = (letters, text) => letters.includes(text) && letters.indexOf(text) === letters.lastIndexOf(text);
  /** The letters of a text, however long, as an anchor has them. */
  const markOf = (letters) => ({ begins: letters.slice(0, OF_A_LINE), length: letters.length, sum: seal(letters) });
  const isAt = (letters, at, { begins, length, sum }) =>
    letters.startsWith(begins, at) && seal(letters.slice(at, at + length)) === sum;
  /** The place of a text that stands there only once. */
  const onlyPlace = (letters, own) => {
    let found;
    for (let at = own.begins ? letters.indexOf(own.begins) : -1; at >= 0; at = letters.indexOf(own.begins, at + 1)) {
      if (!isAt(letters, at, own)) continue;
      if (found !== undefined) return undefined;
      found = at;
    }
    return found;
  };

  /**
   * What stands between two places of the page: its words as one reads them, where that is, and how to find it again. Of a
   * block it also says what it is.
   */
  function passageIn({ endContainer, endOffset, startContainer, startOffset }, block) {
    // It may begin right before a page or a cell, and not in it.
    const part = partOf(startContainer.childNodes[startOffset] ?? startContainer);
    const parts = drawnParts(part);
    const known = read(parts);
    const begin = countTo(known, startContainer, startOffset, false);
    const own = known.text.slice(begin, countTo(known, endContainer, endOffset, true));
    if (!own.trim()) return undefined;
    // Blank lines at its ends do not count, but the indentation of its first line does.
    const [letter, to] = [begin + own.search(/\S/), begin + own.trimEnd().length];
    const [a, b] = [letter, to - 1].map((at) => known.starts.findLastIndex((start) => start <= at));
    const [start, end] = [known.starts[a], known.starts[b + 1] ?? known.text.length];
    const from = letter - /[^\S\n]*$/.exec(known.text.slice(Math.max(begin, start), letter))[0].length;
    const words = written(known, from, to);
    const near = Math.max(start, from - NEAR);
    const lines = written(known, near, Math.min(end, to + NEAR));
    const count = (one, other) => squeeze(known.text.slice(one, other)).length;
    const other = among(lines, count(near, from), words, squeeze(known.text.slice(start, end)), count(start, from));
    const [first, last] = [a, b].map((i) => numberOf(part, parts[i]));
    const { first: one, name } = PARTS[part] ?? {};
    const place = name && (last > first ? `${name}s ${first + one}–${last + one}` : `${name} ${first + one}`);
    return {
      range: rangeOf(known, from, to),
      text: view()?.letters?.(words) ?? words,
      place: [place, block, other].filter(Boolean).join(", "),
      anchor: JSON.stringify({
        layer: view()?.layer,
        block: block === undefined ? undefined : true,
        part,
        first,
        last,
        ...traceOf(scopeOf(known, part, a, b), { from, letter, to, words }),
      }),
    };
  }

  /** For each heading what it says, and what those above it say, nearest first. */
  const sectionsOf = (known) => {
    const open = [];
    return known.headings.map(({ element: { localName: level, textContent } }) => {
      while (open.length && open[0].level >= level) open.shift();
      open.unshift({ level, words: squeeze(textContent) });
      return open.map(({ words }) => words);
    });
  };
  /** The headings a place stands under: so many, or as many as it takes to mean only one section. */
  const sectionAt = (known, place, count) => {
    const sections = (known.sections ??= sectionsOf(known));
    const own = sections[firstOf(known.headings, ({ from }) => from > place) - 1] ?? [];
    const upTo = (section, end) => section.slice(0, end).join("\n");
    const alone = (end) => sections.filter((section) => upTo(section, end) === upTo(own, end)).length === 1;
    return own.slice(0, count ?? own.findIndex((_, i) => alone(i + 1)) + 1);
  };

  /**
   * What a passage is known by, also once the text around it has changed: the headings it stands under, with what stands
   * right before it as far as that stands only there, or else behind it; and its line, if that is a statement. Equal words
   * alone say nothing.
   */
  function traceOf(scope, { from, letter, to, words }) {
    const { letters } = (scope.letters ??= lettersOf(scope.text));
    const own = squeeze(scope.known.text.slice(from, to));
    const lines = linesAround(scope, letter, to);
    const beside = (side) => textsOf(lines, side).find((text) => standsOnce(letters, text));
    const before = beside("before");
    const line = (lines.above[0] ?? "") + own + (lines.below[0] ?? "");
    const lone = new TextEncoder().encode(line).length >= STATEMENT || line.length === letters.length;
    return {
      from: from - scope.start,
      to: to - scope.start,
      sealed: scope.sealed,
      ...markOf(own),
      words: seal(words.trimStart()),
      section: sectionAt(scope.known, letter),
      before,
      after: before ? undefined : beside("after"),
      line: lone && onlyPlace(letters, markOf(line)) >= 0 ? { ...markOf(line), at: lines.above[0].length } : undefined,
    };
  }

  /** Where a passage stands in a text that has changed. */
  function movedTo(scope, place) {
    const { letters, backTo } = (scope.letters ??= lettersOf(scope.text));
    const { after, before, length, line, section } = place;
    const rangeAt = (at) => [scope.start + backTo(at), scope.start + backTo(at + length - 1) + 1];
    const [side, text] = before ? ["before", before] : ["after", after];
    if (text && standsOnce(letters, text)) {
      const at = letters.indexOf(text) + (before ? before.length : -length);
      // It has to be the same line, not only end like it.
      const same = ([from, to]) =>
        sectionAt(scope.known, from, section.length).join("\n") === section.join("\n") &&
        textsOf(linesAround(scope, from, to), side).some((other) => other === text);
      if (at >= 0 && isAt(letters, at, place) && same(rangeAt(at))) return rangeAt(at);
    }
    const at = line && onlyPlace(letters, line);
    return at === undefined ? undefined : rangeAt(at + line.at);
  }

  /** What an anchor says. The first versions wrote a list, and counted differently: there the words must be enough. */
  const placeOf = ({ anchor }) => {
    const layer = view()?.layer;
    const place = anchor === undefined ? { layer } : JSON.parse(anchor);
    if (!Array.isArray(place)) return place;
    const [kind, first, from, last, to, version, side] = place;
    if (kind === 3) return { layer, part: ROW, first, last, from, to, side, revision: version };
    return { layer, part: Object.keys(PARTS)[Math.min(kind, 3)], first, last, twice: side === true };
  };
  /** What only the view itself can draw: cells, and what lies on a page. */
  const isCells = (place) => "sheet" in place || "table" in place || "at" in place;
  const valid = ({ layer, revision: version }) =>
    layer === view()?.layer && (version === undefined || version === revision());

  /**
   * Where a passage stands by now, if it is still the same one: at its old place while the text of its pages has not
   * changed, and else where what it is known by leads to the same words.
   */
  function find(passage, texts = new Map()) {
    const place = placeOf(passage);
    if (!valid(place) || isCells(place)) return undefined;
    const { first = 0, last = first, part, words } = place;
    if (part === ROW) return rowRange(place);
    if (!texts.has(part)) {
      const parts = drawnParts(part);
      const numbers = parts.map((element) => numberOf(part, element));
      texts.set(part, { known: read(parts), numbers, scopes: new Map() });
    }
    const { known, numbers, scopes } = texts.get(part);
    const [a, b] = PARTS[part]?.all ? [0, 0] : [first, last].map((number) => numbers.indexOf(number));
    if (a < 0 || b < a) return undefined;
    const key = `${a}:${b}`;
    if (!scopes.has(key)) scopes.set(key, scopeOf(known, part, a, b));
    const scope = scopes.get(key);
    const reads = ([from, to]) => words === undefined || seal(written(known, from, to).trimStart()) === words;
    const old = [scope.start + place.from, scope.start + place.to];
    if (place.sealed === scope.sealed && reads(old)) return rangeOf(known, ...old);
    // Of an old anchor, or without one, there are only the words.
    const own = markOf(squeeze(passage.text));
    const now = movedTo(scope, "sum" in place ? place : { ...own, line: place.twice ? undefined : { ...own, at: 0 } });
    return now && reads(now) ? rangeOf(known, ...now) : undefined;
  }

  /** What is drawn of a passage in a list of rows, of which only those in view are in the page. */
  function rowRange({ first, from, last, side, to }) {
    const list = view();
    if (!list?.between) return undefined;
    const [a, b] = [
      { index: first - list.offset, offset: from },
      { index: last - list.offset, offset: to },
    ];
    const ranges = [];
    for (const part of whole().querySelectorAll(".row-list > [data-index]")) {
      const i = Number(part.dataset.index);
      const row = list.rows[i];
      if (i < a.index || i > b.index || !row) continue;
      const target = side ? part.querySelector(side === "right" ? ".after .value" : ".before .value") : part;
      if (!target) continue;
      const before = side === "right" ? (row.left?.text.length ?? 0) + 1 : 0;
      const known = read([target]);
      const range = rangeOf(
        known,
        i === a.index ? Math.max(0, a.offset - before) : 0,
        i === b.index ? Math.min(known.text.length, b.offset - before) : known.text.length,
      );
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

  function passageOfRows(list, ends, block) {
    if (!ends) return;
    let [a, b] = ends;
    const line = (i) => list.rows[i].text;
    while (a.index < b.index && a.offset === line(a.index).length) a = { index: a.index + 1, offset: 0 };
    while (a.index < b.index && !b.offset) b = { index: b.index - 1, offset: line(b.index - 1).length };
    const text = list.between(a, b);
    if (!text.trim()) return;
    const place = {
      layer: list.layer,
      block: block === undefined ? undefined : true,
      part: ROW,
      first: a.index + list.offset,
      from: a.offset,
      last: b.index + list.offset,
      to: b.offset,
      side: list.sideOf?.(a, b),
      revision: revision(),
    };
    return { text, place: list.nameOf(a, b), anchor: JSON.stringify(place), range: rowRange(place) };
  }

  /** The passage a view makes of one of its blocks: from its words, its rows, or as the view itself says it. */
  function quote({ anchor, object, range, rows, text, what }) {
    const passage = rows ? passageOfRows(view(), rows, what) : range && passageIn(range, what);
    if (passage) return { ...passage, text: text ?? passage.text };
    const thing = object?.();
    const place = { layer: view()?.layer, block: true, revision: revision(), ...anchor, object: thing?.mark };
    const said = text ?? thing?.text;
    return said && { text: said, place: what, anchor: JSON.stringify(place) };
  }

  function selectedText() {
    const selection = getSelection();
    if (!selection?.rangeCount) return undefined;
    if (!selection.isCollapsed) return passageIn(selection.getRangeAt(0));
    // Of a selection inside a component the page gets to know only the text.
    return String(selection).trim() ? { text: String(selection) } : undefined;
  }

  function selected() {
    const shown = view();
    const cells = shown?.chosen?.();
    if (!cells) return shown?.between ? passageOfRows(shown, shown.ends) : selectedText();
    const place = { layer: shown.layer, ...JSON.parse(cells.anchor), revision: revision() };
    return { ...cells, anchor: JSON.stringify(place) };
  }

  return {
    find,
    quote,
    selected,
    /** Whether a passage is a block, which gets a frame. Of anything else the words are colored. */
    framed: (passage) => placeOf(passage).block === true,
    /** Whether a passage is from the view that is in front, and from this version of the file if it depends on that. */
    isHere: (passage) => valid(placeOf(passage)),
    /** Brings the part of the document a passage is in into view. False while that is still on its way. */
    approach(passage) {
      const shown = view();
      if (!shown) return !globalThis.documentReady;
      const place = placeOf(passage);
      const { first, layer, object, part } = place;
      // It may be in the text of the file while the preview of that is in front, or the other way round.
      if (layer !== shown.layer && shown.other) {
        shown.other(place);
        return false;
      }
      if (object) elements.objects.find(object)?.scrollIntoView({ block: "center" });
      else if (isCells(place)) {
        if (valid(place)) shown.choose?.(place);
      } else if (part === ROW) {
        if (shown.between) shown.goTo(first + 1);
      } else if (part && !PARTS[part].all) shown.goTo?.(first + PARTS[part].first);
      return true;
    },
    rects({ anchor, range }) {
      const place = placeOf({ anchor });
      if (range && place.block) {
        const list = view();
        // The same frame as when it was chosen: words alone are smaller than their cell or card.
        if (place.part !== ROW) return elements.frames(range, !list?.blocks);
        return [list.boxOf(place.first - list.offset, place.last - list.offset)].filter(Boolean);
      }
      if (range) return (range.segments ?? [range]).flatMap((part) => [...part.getClientRects()]);
      if (place.object) return valid(place) ? elements.objects.rects(place.object) : [];
      return isCells(place) && valid(place) ? (view()?.rects?.(place) ?? []) : [];
    },
  };
};
