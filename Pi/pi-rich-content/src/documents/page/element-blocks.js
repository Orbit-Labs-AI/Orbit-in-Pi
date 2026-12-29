/**
 * The blocks of a page made of elements: a paragraph, a row, a picture, a card, a heading with its section. One is a run of
 * neighbors from `first` to `last`, mostly a single element; of a picture it can be a `region`, in parts of its size.
 */
globalThis.piElementBlocks = ({ view, whole }) => {
  /** What each kind is called, by its tag or its role. */
  const NAMES = Object.entries({
    aside: "aside",
    audio: "audio",
    button: "button menuitem tab",
    cell: "cell columnheader gridcell rowheader td th",
    code: "pre",
    dialog: "dialog",
    drawing: "svg",
    entry: "dd dt",
    field: "checkbox combobox input radio select slider switch textarea textbox",
    figure: "figure",
    footer: "footer",
    form: "fieldset form",
    formula: "math",
    frame: "embed iframe object",
    header: "header",
    item: "li listitem",
    list: "dl list menu ol ul",
    navigation: "nav navigation",
    paragraph: "p",
    picture: "canvas img",
    quotation: "blockquote",
    row: "row tr",
    section: "article details main region section tabpanel",
    table: "grid table",
    video: "video",
  });
  const KINDS = new Map(NAMES.flatMap(([kind, names]) => names.split(" ").map((name) => [name, kind])));
  /** What our own pages and KaTeX call their parts. */
  const CLASSES = new Map([
    ["code-block", "code"],
    ["diagram", "diagram"],
    ["equation", "formula"],
    ["image-frame", "picture"],
    ["image-placeholder", "picture"],
    ["katex-display", "formula"],
    ["result", "output"],
  ]);
  /** These are one thing, whatever they are made of. */
  const ATOMS = new Set(["audio", "button", "code", "field", "formula", "frame", "picture", "video"]);
  /** These hold others: the space between those says nothing of its own. */
  const GROUPS = new Set(
    "aside card diagram dialog drawing figure footer form group header list navigation output quotation row section table".split(
      " ",
    ),
  );
  const MEDIA = "img,canvas,video";
  const TITLE = "caption,figcaption,legend,summary";
  const SHAPES = "rect,circle,ellipse,path,polygon,polyline,line,image,use";
  const HEADER = "header,hgroup,[class*=head i],[class*=title i]";
  /** Around a point in a gap between two blocks, so far away the nearer one is looked for. */
  const GAPS = [8, -8, 18, -18];
  /** Children looked at to say something about an element. A longer list says it with its first ones. */
  const MANY = 200;
  /** With fewer letters than this a card is chosen as a whole. */
  const SMALL_CARD = 120;
  /** A shorter drag on a picture is a click on it. */
  const MIN_REGION = 8;

  const parentOf = (element) => element.parentElement ?? element.getRootNode().host;
  const isRoot = (element) => !element || element === whole() || element === document.body;
  const boxOf = (element) => element.getBoundingClientRect();

  const hasText = (element) => {
    let node = element.firstChild;
    for (let i = 0; node && i < MANY; i++, node = node.nextSibling)
      if (node.nodeType === 3 && node.data.trim()) return true;
    return false;
  };
  const isPainted = (style) =>
    style.backgroundImage !== "none" ||
    style.boxShadow !== "none" ||
    !/^rgba\(.*, 0\)$|\/ 0\)$/.test(style.backgroundColor) ||
    ["Top", "Right", "Bottom", "Left"].some((side) => parseFloat(style[`border${side}Width`]) > 0);

  /** A part of a drawing that says what it is: one with a label, or a shape with its text. */
  const isPart = (element) => {
    if (element.ariaLabel || element.querySelector(":scope > title")) return true;
    if (element.localName === "text") return parentOf(element).localName !== "g" || !isPart(parentOf(element));
    if (element.localName !== "g" || !element.querySelector("text,foreignObject")) return false;
    const [own, all] = [boxOf(element), boxOf(element.ownerSVGElement)];
    return !!element.querySelector(SHAPES) && own.width * own.height < 0.4 * all.width * all.height;
  };

  const kindOf = (element) => {
    if (element.ownerSVGElement) return isPart(element) ? "part" : undefined;
    for (const name of element.classList) if (CLASSES.has(name)) return CLASSES.get(name);
    // A picture made of shapes has parts, whatever its role says.
    const kind =
      element.localName === "svg"
        ? "drawing"
        : (KINDS.get(element.getAttribute("role")) ?? KINDS.get(element.localName));
    if (kind) return kind;
    if (levelOf(element)) return "heading";
    const style = getComputedStyle(element);
    if (/^(?:inline|contents|none|ruby)$/.test(style.display)) return undefined;
    if (hasText(element)) return element.localName === "a" ? "link" : "text";
    return isPainted(style) && element.firstElementChild ? "card" : undefined;
  };

  const levelOf = (element) => {
    const { localName } = element;
    if (localName.length === 2 && localName[0] === "h" && localName !== "hr") return Number(localName[1]);
    return element.getAttribute("role") === "heading" ? Number(element.ariaLevel) || 2 : undefined;
  };
  /** The heading an element is, or begins with. */
  const headOf = (element, depth = 3) => {
    if (!element || levelOf(element)) return element ?? undefined;
    return depth ? headOf(element.firstElementChild, depth - 1) : undefined;
  };

  /** Groups nobody sees as such: what is in them belongs to what they are in. */
  const isClear = (element) =>
    /^t(?:body|head|foot)$/.test(element.localName) || (!!view() && element.matches(".part:not([data-cell])"));
  const containerOf = (element) => {
    let parent = parentOf(element);
    while (parent && !isRoot(parent) && isClear(parent)) parent = parentOf(parent);
    return parent;
  };
  /** Whether there is something of an element to see. */
  const says = (element) => {
    if (/^(?:br|hr|wbr|script|style|template|link|meta|title|defs)$/.test(element.localName)) return false;
    const { height, width } = boxOf(element);
    return width > 0 && height > 0 && element.checkVisibility({ visibilityProperty: true });
  };
  const NEXT = { child: "firstElementChild", sibling: "nextElementSibling" };
  const PREVIOUS = { child: "lastElementChild", sibling: "previousElementSibling" };
  /** The first of these and what follows it that says something, in clear groups what is in them. */
  const visible = (element, way) => {
    for (let node = element; node; node = node[way.sibling]) {
      const own = isClear(node) ? visible(node[way.child], way) : says(node) ? node : undefined;
      if (own) return own;
    }
    return undefined;
  };
  const beside = (element, way) => {
    for (let node = element; node; node = parentOf(node)) {
      const next = visible(node[way.sibling], way);
      if (next) return next;
      const parent = parentOf(node);
      if (!parent || isRoot(parent) || !isClear(parent)) return undefined;
    }
    return undefined;
  };
  /** The heading a neighbor is for those beside it. That of a card ends with the card. */
  const leading = (element) => {
    if (levelOf(element)) return element;
    if (!element.firstElementChild) return undefined;
    const isWrapper =
      isClear(element) || (element.childElementCount === 1 && !hasText(element)) || element.matches(HEADER);
    return isWrapper ? headOf(element) : undefined;
  };
  /** The nearest neighbor that is a heading above this level. A page may have very many: only headings are measured. */
  const headingBeside = (element, way, level) => {
    for (let node = element; ;) {
      const next = node[way.sibling];
      const head = next && leading(next);
      if (head && levelOf(head) < level && says(head)) return isClear(next) ? head : next;
      node = next ?? parentOf(node);
      if (!node || (!next && (isRoot(node) || !isClear(node)))) return undefined;
    }
  };
  const lastBeside = (element) => {
    let parent = parentOf(element);
    while (isClear(parent) && !isRoot(parentOf(parent))) parent = parentOf(parent);
    if (isClear(parent)) parent = parentOf(parent);
    return visible(parent.lastElementChild, PREVIOUS);
  };
  const membersOf = function* ({ first, last }) {
    for (let node = first; node; node = node === last ? undefined : beside(node, NEXT)) yield node;
  };

  const one = (element) => ({ first: element, last: element });
  /** Whether nothing else is to be seen in an element than one of its children. */
  const isOnly = (child, parent) =>
    !hasText(parent) && !beside(child, NEXT) && !beside(child, PREVIOUS) && parentOf(child) === parent;
  /** What an element is wrapped in without anything beside it, such as the paragraph of an item, is that same block. */
  const outermost = (element) => {
    let result = element;
    for (let parent = parentOf(element); parent && !isRoot(parent) && !isClear(parent); parent = parentOf(parent)) {
      if (parent.ownerSVGElement || !isOnly(result, parent)) break;
      const [outer, inner] = [boxOf(parent), boxOf(result)];
      const near = ["left", "top", "right", "bottom"].every((side) => Math.abs(outer[side] - inner[side]) < 24);
      if (!near && !kindOf(parent)) break;
      result = parent;
    }
    return result;
  };

  /** All members of a group are that group. */
  const run = (first, last) => {
    const container = containerOf(first);
    const all = !isRoot(container) && !beside(first, PREVIOUS) && !beside(last, NEXT) && !hasText(container);
    return first !== last && all && container.localName !== "article" ? one(container) : { first, last };
  };
  /** A heading with what stands below it, up to the next one that is as high. */
  const sectionOf = (heading) => {
    let first = heading;
    for (let parent = containerOf(first); !isRoot(parent); parent = containerOf(first)) {
      if (beside(first, PREVIOUS) || (beside(first, NEXT) && !parent.matches(HEADER))) break;
      first = parent;
    }
    const next = headingBeside(first, NEXT, levelOf(heading) + 1);
    const end = next ? beside(next, PREVIOUS) : lastBeside(first);
    return run(first, end ?? first);
  };
  /** The nearest heading above an element, if it is higher than a level. */
  const headingAbove = (element, level = 7) => {
    for (let node = element; !isRoot(node); node = containerOf(node)) {
      const member = headingBeside(node, PREVIOUS, level);
      if (member) return headOf(member);
    }
    return undefined;
  };

  const deepest = ({ x, y }, root = document) => {
    const node = root.elementFromPoint(x, y);
    if (!node || node === root.host) return undefined;
    return (node.shadowRoot && deepest({ x, y }, node.shadowRoot)) ?? node;
  };
  const isIn = ({ bottom, left, right, top }, { x, y }) => x >= left && x < right && y >= top && y < bottom;
  /** What another page is in lets no pointer through, see block-picker.js. */
  const frameAt = (point) =>
    ["iframe", "object", "embed"]
      .flatMap((name) => [...document.getElementsByTagName(name)])
      .find((frame) => isIn(boxOf(frame), point) && frame.checkVisibility());
  const blockAround = (node) => {
    let found;
    // The words in a shape are a part of the drawing.
    for (let element = node?.closest?.("foreignObject") ?? node; !isRoot(element); element = parentOf(element)) {
      const kind = kindOf(element);
      if (ATOMS.has(kind)) found = element;
      else if (kind) found ??= element;
    }
    if (!found || !whole().contains(outside(found))) return undefined;
    return (/^(?:paragraph|text)$/.test(kindOf(found)) && cardAround(found)) || found;
  };
  /** A number and its label in a small card say something only together. */
  const cardAround = (element) => {
    for (let parent = parentOf(element); !isRoot(parent); parent = parentOf(parent)) {
      const { height } = boxOf(parent);
      if (height > innerHeight / 2) return undefined;
      if (kindOf(parent) === "card")
        return parent.childElementCount > 1 && parent.textContent.length <= SMALL_CARD ? parent : undefined;
    }
    return undefined;
  };
  /** The element of the page itself that a node of a component belongs to. */
  const outside = (node) => (node.getRootNode().host ? outside(node.getRootNode().host) : node);
  /** Both questions about one place are answered with one look: in a long page that takes a while. */
  let seen = {};
  const elementAt = (point) => {
    if (seen.point !== point) seen = { point, element: lookAt(point) };
    return seen.element;
  };
  const lookAt = (point) => {
    const frame = frameAt(point);
    if (frame) return frame;
    const hit = deepest(point);
    const label = view() && hit?.closest("text[data-of]");
    const node = (label && label.ownerSVGElement.getElementById(label.dataset.of)) ?? hit;
    // What names something stands for all of it.
    const named = node?.closest(TITLE)?.parentElement;
    if (named) return blockAround(named);
    const found = node && blockAround(node);
    if (!node || (found && !GROUPS.has(kindOf(found)))) return found;
    // One points at a card by its margin. What does not fit into the window is chosen by its heading or with the keys.
    if (found && isPainted(getComputedStyle(found)) && boxOf(found).height <= innerHeight) return found;
    for (const gap of GAPS) {
      const near = blockAround(deepest({ x: point.x, y: point.y + gap }) ?? document.body);
      if (near && near !== found && (!found || found.contains(near))) return near;
    }
    return undefined;
  };

  /** The place of the picture itself in its element, which may be larger. */
  const pictureBox = (media) => {
    const { height, left, top, width } = boxOf(media);
    const { height: own, width: wide } = sizeOf(media);
    if (!own || getComputedStyle(media).objectFit !== "contain") return { height, left, top, width };
    const scale = Math.min(width / wide, height / own);
    const [w, h] = [wide * scale, own * scale];
    return { height: h, left: left + (width - w) / 2, top: top + (height - h) / 2, width: w };
  };
  const sizeOf = (media) => {
    const drawn = media.localName === "svg" ? media.viewBox.baseVal : undefined;
    return {
      width: drawn?.width ?? media.naturalWidth ?? (media.videoWidth || media.width),
      height: drawn?.height ?? media.naturalHeight ?? (media.videoHeight || media.height),
    };
  };
  const placeIn = (media, { x, y }) => {
    const { height, left, top, width } = pictureBox(media);
    const within = (at) => Math.max(0, Math.min(1, at));
    return [within((x - left) / width), within((y - top) / height)];
  };
  const mediaIn = (element) => {
    if (element.matches(MEDIA)) return element;
    const all = ATOMS.has(kindOf(element)) || kindOf(element) === "figure" ? element.querySelectorAll(MEDIA) : [];
    return all.length === 1 ? all[0] : undefined;
  };
  const spotIn = (media, point) => {
    const [x, y] = placeIn(media, point);
    return { ...one(media), region: [x, y, x, y] };
  };

  const ids = new WeakMap();
  let count = 0;
  const idOf = (element) => {
    if (!ids.has(element)) ids.set(element, ++count);
    return ids.get(element);
  };
  const key = ({ first, last, region }) => [idOf(first), idOf(last), ...(region ?? [])].join("-");
  const { DOCUMENT_POSITION_CONTAINED_BY: INSIDE, DOCUMENT_POSITION_CONTAINS: AROUND } = Node;
  const { DOCUMENT_POSITION_FOLLOWING: BEHIND, DOCUMENT_POSITION_PRECEDING: BEFORE } = Node;
  /** A node of a component is where that component is, seen from outside. */
  const seenFrom = (node, other) => {
    let seen = node;
    while (seen && seen.getRootNode() !== other.getRootNode()) seen = seen.getRootNode().host;
    return seen;
  };
  const holds = (outer, inner) => {
    if (outer.region) {
      if (!inner.region || inner.first !== outer.first || key(outer) === key(inner)) return false;
      const [a, b] = [outer.region, inner.region];
      return a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
    }
    const [first, last] = [seenFrom(inner.first, outer.first), seenFrom(inner.last, outer.last)];
    if (!first || !last) return false;
    const [from, to] = [outer.first.compareDocumentPosition(first), outer.last.compareDocumentPosition(last)];
    const covers = (!from || from & BEHIND) && (!to || to & INSIDE || (to & BEFORE && !(to & AROUND)));
    return !!covers && (key(outer) !== key({ ...inner, region: undefined }) || !!inner.region);
  };

  /** The two members of the closest group both blocks are in, in the order they stand there. */
  const lifted = (one, other) => {
    const chain = new Map();
    for (let node = one.first; !isRoot(node); node = containerOf(node)) chain.set(containerOf(node), node);
    for (let node = other.first; !isRoot(node); node = containerOf(node)) {
      const own = chain.get(containerOf(node));
      if (own) return own.compareDocumentPosition(node) & BEFORE ? [node, own] : [own, node];
    }
    return undefined;
  };

  const outOf = (block) => {
    const { first, last, region } = block;
    if (region) return one(outermost(first));
    const own = headOf(first);
    const isSection = own && (first !== own || last !== own);
    if (own && !isSection && key(sectionOf(own)) !== key(block)) return sectionOf(own);
    for (let node = first; !isRoot(node); node = containerOf(node)) {
      const above = headingBeside(node, PREVIOUS, isSection ? levelOf(own) : 7);
      const section = above && sectionOf(headOf(above));
      if (section && holds(section, block)) return section;
      const parent = containerOf(node);
      if (isRoot(parent)) return undefined;
      if (holds(one(parent), block) && (kindOf(parent) || !isOnly(node, parent))) return one(parent);
    }
    return undefined;
  };
  const into = ({ first, last, region }) => {
    if (region) return undefined;
    if (first !== last) return one(first);
    if (ATOMS.has(kindOf(first)) || hasText(first)) return undefined;
    const child = visible(first.firstElementChild, NEXT);
    if (!child) return undefined;
    return isOnly(child, first) ? into(one(child)) : one(child);
  };
  const cellBeside = ({ first: cell }, way) => {
    const row = cell.closest("tr");
    if (way === "left" || way === "right") {
      const next = beside(cell, way === "left" ? PREVIOUS : NEXT);
      return next ? one(next) : way === "left" ? one(row) : undefined;
    }
    const next = beside(row, way === "up" ? PREVIOUS : NEXT);
    return next?.cells?.[cell.cellIndex] && one(next.cells[cell.cellIndex]);
  };
  const step = (block, way) => {
    if (!block.region && block.first === block.last && block.first.matches("td,th")) return cellBeside(block, way);
    if (way === "left") return outOf(block);
    if (way === "right") return into(block);
    const next = way === "up" ? beside(block.first, PREVIOUS) : beside(block.last, NEXT);
    if (next) return one(next);
    // Behind the last one in a group comes what follows the group.
    const parent = containerOf(block.first);
    return isRoot(parent) ? undefined : step(one(parent), way);
  };

  /** The block that is made of what stands between two places of the page. */
  const between = ({ endContainer, endOffset, startContainer, startOffset }) => {
    const nodes = [
      startContainer.childNodes[startOffset] ?? startContainer,
      endContainer.childNodes[endOffset - 1] ?? endContainer,
    ];
    const ends = nodes.map((node) => blockAround(node instanceof Element ? node : node.parentElement));
    if (!ends.every(Boolean)) return undefined;
    const [first, last] = ends.map((element) => one(outermost(element)));
    return first.first === last.first ? first : run(...(lifted(first, last) ?? [first.first, last.first]));
  };

  const memberOf = (whole, spot) => {
    const container = containerOf(whole.first);
    for (let node = seenFrom(spot, whole.first); node && !isRoot(node); node = containerOf(node))
      if (containerOf(node) === container) return node;
    return undefined;
  };

  return {
    at(point) {
      const element = elementAt(point);
      if (!element) return undefined;
      return levelOf(element) ? sectionOf(element) : one(outermost(element));
    },
    spot(point, from) {
      if (from?.region) return spotIn(from.first, point);
      const element = elementAt(point);
      if (!element || (from && holds(one(element), from))) return undefined;
      const media = mediaIn(element);
      return media ? spotIn(media, point) : one(outermost(element));
    },
    step,
    span(from, to) {
      if (from.region) {
        const [a, b] = [from.region, to.region];
        const region = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(a[i], b[i]));
        const { height, width } = pictureBox(from.first);
        const [w, h] = [(region[2] - region[0]) * width, (region[3] - region[1]) * height];
        return [Math.max(w, h) < MIN_REGION ? one(outermost(from.first)) : { ...from, region }];
      }
      const ends = lifted(from, to);
      return ends ? [run(...ends)] : [from, to];
    },
    key,
    holds,
    part(whole, spot) {
      if (whole.first === whole.last) return whole;
      const member = memberOf(whole, spot.first);
      return member ? one(member) : whole;
    },
    without(whole, other) {
      if (whole.first === whole.last) return holds(other, whole) || holds(whole, other) ? [] : [whole];
      const [first, last] = [memberOf(whole, other.first), memberOf(whole, other.last)];
      if (!first || !last) return [whole];
      const [starts, ends] = [first.compareDocumentPosition(whole.last), last.compareDocumentPosition(whole.first)];
      if (starts & BEFORE || ends & BEHIND) return [whole];
      const before = first !== whole.first && first.compareDocumentPosition(whole.first) & BEFORE;
      const after = last !== whole.last && last.compareDocumentPosition(whole.last) & BEHIND;
      return [
        ...(before ? [{ first: whole.first, last: beside(first, PREVIOUS) }] : []),
        ...(after ? [{ first: beside(last, NEXT), last: whole.last }] : []),
      ];
    },
    /** What the rest of the mode asks about the elements of a block. */
    between,
    parts: {
      containerOf,
      headOf,
      headingAbove,
      isPainted,
      kindOf,
      levelOf,
      membersOf,
      outside,
      pictureBox,
      sectionOf,
      sizeOf,
    },
  };
};
