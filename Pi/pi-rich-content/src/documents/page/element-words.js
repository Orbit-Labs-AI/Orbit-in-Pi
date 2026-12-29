/** What a block of elements is called, where it is drawn, and what a reply quotes of it. */
globalThis.piElementWords = ({ read, view, whole, written }, blocks) => {
  const {
    containerOf,
    headOf,
    headingAbove,
    isPainted,
    kindOf,
    levelOf,
    membersOf,
    pictureBox,
    sectionOf,
    sizeOf,
    outside,
  } = blocks.parts;
  const PLURALS = { entry: "entries", text: "texts" };
  /** As much of a title as one takes in at a glance. */
  const MAX_TITLE = 60;
  const MANY = 200;
  /** What is scrolled to stands a little away from the edge. */
  const MARGIN = 12;

  const oneLine = (text = "") => {
    const line = text.replace(/\s+/g, " ").trim().replace(/[“”]/g, '"');
    return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1).trimEnd()}…` : line;
  };
  const titled = (kind, title) => (title ? `${kind} “${title}”` : kind);
  const plural = (kind, count) => (count === 1 ? kind : `${count} ${PLURALS[kind] ?? `${kind}s`}`);

  const labelOf = (element) => {
    const named = element.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
    const labels = named.map((id) => element.getRootNode().getElementById?.(id)?.textContent ?? "").join(" ");
    const own = element.querySelector(":scope > :is(title,caption,figcaption,legend,summary)")?.textContent;
    return oneLine(labels || element.ariaLabel || element.getAttribute("alt") || own || element.title || "");
  };
  const fileOf = ({ currentSrc = "", src = currentSrc }) =>
    /^(?:data|blob):/.test(src) || typeof src !== "string" ? "" : decodeURI(src.split(/[?#]/)[0].split("/").at(-1));
  const cellName = (cell) => {
    const table = cell.closest("table");
    const [column] = [...(table?.rows ?? [])].map((row) => row.cells[cell.cellIndex]);
    if (column === cell) return cell.matches("th") ? "column title" : "cell";
    const [first] = cell.parentElement.cells ?? [];
    const names = [column, first].map((other) => (other === cell ? "" : oneLine(other?.textContent)));
    return names.every(Boolean) ? `cell “${names[0]}” of “${names[1]}”` : titled("cell", names[0] || names[1]);
  };

  /** What gives each kind its title, besides a label. */
  const TITLES = {
    button: (element) => oneLine(element.textContent),
    field: (element) => {
      // A label can hold its field, with all the options of that.
      const [label] = element.labels ?? [];
      const own = [...(label?.childNodes ?? [])].filter((node) => !node.contains(element));
      return oneLine(own.map((node) => node.textContent).join("") || element.placeholder || element.name);
    },
    link: (element) => oneLine(element.textContent),
    part: (element) => oneLine(element.querySelector("text,foreignObject")?.textContent ?? element.textContent),
    picture: (element) => {
      const media = element.matches("img") ? element : element.querySelector("img");
      return media ? oneLine(media.alt || fileOf(media)) : "";
    },
    row: (element) => oneLine((element.cells?.[0] ?? element.firstElementChild)?.textContent),
  };
  /** These are what they say; a title would only repeat it. */
  const UNTITLED = new Set(["cell", "formula", "item", "list", "paragraph", "quotation", "text"]);
  const nameOfElement = (element) => {
    const kind = kindOf(element);
    if (!kind || (kind === "card" && element.childElementCount === 1 && kindOf(element.firstElementChild)))
      return element.childElementCount === 1
        ? nameOfElement(element.firstElementChild)
        : titled("group", titleIn(element));
    if (kind === "cell") return element.matches("td,th") ? cellName(element) : kind;
    if (kind === "part") {
      const drawing = view() && element.closest(".diagram") ? "diagram" : "drawing";
      return `${titled(kind, labelOf(element) || TITLES.part(element))} of the ${drawing}`;
    }
    if (kind === "code") {
      const language = element.querySelector(".block-label")?.textContent;
      return language && language !== "Code" ? `${kind} (${oneLine(language)})` : kind;
    }
    if (UNTITLED.has(kind) || element.matches(".diagram")) return kind;
    return titled(kind, labelOf(element) || (TITLES[kind] ?? titleIn)(element));
  };
  const titleIn = (element) => oneLine(element.querySelector("h1,h2,h3,h4,h5,h6")?.textContent);

  /** What a block is, in words both the user and the model read. */
  const whatIs = (block) => {
    const { first, last, region } = block;
    if (region) return `region of the ${nameOfElement(first)}`;
    const head = headOf(first);
    if (first === last) {
      // Which cell of a notebook it is, its place says.
      if (view() && first.matches("[data-cell]")) return "";
      return levelOf(first) ? titled("heading", oneLine(first.textContent)) : nameOfElement(first);
    }
    if (head && blocks.key(sectionOf(head)) === blocks.key(block)) return titled("section", oneLine(head.textContent));
    const kinds = new Set([...membersOf(block)].map((member) => nameOfElement(member).split(/ [“(]/)[0]));
    return kinds.size === 1 ? plural([...kinds][0], count(block)) : `${count(block)} blocks`;
  };
  const count = ({ first, last, region }) => {
    if (region || first === last) return 1;
    const head = headOf(first);
    if (head && blocks.key(sectionOf(head)) === blocks.key({ first, last })) return 1;
    let members = 0;
    for (const _ of membersOf({ first, last })) members++;
    return members;
  };
  const whereIs = ({ first }) => {
    const own = headOf(first);
    return oneLine(headingAbove(first, own ? levelOf(own) : undefined)?.textContent);
  };

  const around = (one, other) => ({
    left: Math.min(one.left, other.left),
    top: Math.min(one.top, other.top),
    right: Math.max(one.right, other.right),
    bottom: Math.max(one.bottom, other.bottom),
  });
  const within = (one, other) => ({
    left: Math.max(one.left, other.left),
    top: Math.max(one.top, other.top),
    right: Math.min(one.right, other.right),
    bottom: Math.min(one.bottom, other.bottom),
  });
  const isSeen = ({ bottom, left, right, top }) => right > left && bottom > top;
  const boxOf = (element) => {
    const { bottom, left, right, top } = element.getBoundingClientRect();
    if (right > left || bottom > top) return { bottom, left, right, top };
    // With display: contents only what is in it has a place.
    const range = new Range();
    range.selectNodeContents(element);
    return range.getBoundingClientRect();
  };
  const boxOfBlock = ({ first, last, region }) => {
    if (region) {
      const { height, left, top, width } = pictureBox(first);
      const [x, y, right, bottom] = region;
      return {
        left: left + x * width,
        top: top + y * height,
        right: left + right * width,
        bottom: top + bottom * height,
      };
    }
    let box = around(boxOf(first), boxOf(last));
    let i = 0;
    for (const member of membersOf({ first, last })) {
      if (++i > MANY) break;
      box = around(box, boxOf(member));
    }
    return box;
  };
  /** Only what an area that scrolls lets one see of it. */
  const clipped = (element, box) => {
    let seen = box;
    for (let node = element.parentElement ?? element.getRootNode().host; node; node = node.parentElement) {
      if (!isSeen(seen) || node === document.body) break;
      if (!/^visible( visible)?$/.test(getComputedStyle(node).overflow))
        seen = within(seen, node.getBoundingClientRect());
    }
    return seen;
  };

  const scrollerOf = (element) => {
    for (let node = element; node && node !== document.body; node = node.parentElement ?? node.getRootNode().host)
      if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))
        return node;
    return document.scrollingElement;
  };

  const rangeOf = ({ first, last }) => {
    const range = new Range();
    range.setStartBefore(first);
    range.setEndAfter(last);
    return range;
  };
  /** The source of a diagram says more than the letters in its picture. */
  const sourceOf = (element) => {
    const diagram = view() && element.matches(".diagram,[data-mermaid]") ? element : undefined;
    const source = diagram?.querySelector("details code")?.textContent ?? diagram?.dataset.source;
    return source && `\`\`\`mermaid\n${source.trimEnd()}\n\`\`\``;
  };
  const valueOf = (field) => {
    if (field.type === "password") return "";
    if (/^(?:checkbox|radio)$/.test(field.type)) return field.checked ? "chosen" : "not chosen";
    return field.selectedOptions ? [...field.selectedOptions].map(({ label }) => label).join(", ") : field.value;
  };
  /** What an element shows, as far as one can tell that without looking at it. */
  const signOf = (element) => {
    const { height, width } = sizeOf(element);
    const { ariaLabel, currentSrc, data, localName, name, src, textContent, type } = element;
    const shows = [currentSrc || src || data, name, type, ariaLabel, textContent.slice(0, MANY)];
    return JSON.stringify([localName, height, width, ...shows.map((said) => String(said ?? "").slice(-MANY))]);
  };
  /** What has no words to find it by is known by its number among its like, and by what it shows. */
  const objects = {
    mark(part, region) {
      // The page has no way into a component from outside: of a part of one the component is marked.
      const element = outside(part);
      const tag = element.localName;
      const nth = [...whole().querySelectorAll(tag)].indexOf(element);
      return { tag, nth, sign: signOf(element), region };
    },
    find({ nth, sign, tag }) {
      const all = [...whole().querySelectorAll(tag)];
      if (all[nth] && signOf(all[nth]) === sign) return all[nth];
      const same = all.filter((element) => signOf(element) === sign);
      return same.length === 1 ? same[0] : undefined;
    },
    rects(mark) {
      const element = objects.find(mark);
      return element ? [boxOfBlock({ first: element, last: element, region: mark.region })] : [];
    },
  };

  /** What has no words of its own to select is quoted as what it is. */
  const objectIn = ({ first, region }) => {
    const media = first.matches("img,canvas,video") ? first : (first.querySelector("img,canvas,video") ?? first);
    const { height, width } = sizeOf(media);
    const size = height && width ? `${width} × ${height} px` : "";
    if (!region) {
      const field = first.matches("input,select,textarea") ? first : first.querySelector("input,select,textarea");
      const isPart = first.ownerSVGElement || first.matches("button,[role=button]");
      const said = field ? valueOf(field) : isPart ? first.textContent || labelOf(first) : "";
      const text = oneLine(said) || `[${[nameOfElement(first), size].filter(Boolean).join(", ")}]`;
      return { mark: objects.mark(media), text };
    }
    const [left, top, right, bottom] = region.map((at, i) => Math.round(at * (i % 2 ? height : width)));
    return { mark: objects.mark(media, region), text: `[x ${left}–${right}, y ${top}–${bottom} of ${size}]` };
  };

  const api = {
    ...blocks,
    count,
    objects,
    name: (block) => {
      const cell = view() && block.first.closest("[data-cell]")?.dataset.cell;
      return [cell && `cell ${Number(cell) + 1}`, whereIs(block), whatIs(block)].filter(Boolean).join(" · ");
    },
    /** The block a passage was made of, as it stands in the page by now. */
    again({ anchor }, range) {
      const { object } = JSON.parse(anchor);
      if (!object) return range && blocks.between(range);
      const element = objects.find(object);
      return element && { first: element, last: element, ...(object.region ? { region: object.region } : {}) };
    },
    isGone: ({ first, last }) => !first.isConnected || !last.isConnected,
    rects(block) {
      if (!block.first.isConnected || !block.last.isConnected) return [];
      const box = clipped(block.first, boxOfBlock(block));
      return isSeen(box) ? [box] : [];
    },
    /** What has an edge of its own is framed there; text gets some air. */
    air({ first, last, region }) {
      const edged = first.matches("td,th,tr,img,canvas,video,svg *") || isPainted(getComputedStyle(first));
      return region || (first === last && edged) ? 0 : 4;
    },
    /** The frame of a block that says what stands between two places; one of a page that only knows words is around these. */
    frames(range, isElement) {
      const block = isElement ? blocks.between(range) : undefined;
      const boxes = block ? api.rects(block) : [range.getBoundingClientRect()];
      const air = block ? api.air(block) : 4;
      return boxes.map(
        ({ bottom, left, right, top }) =>
          new DOMRect(left - air, top - air, right - left + 2 * air, bottom - top + 2 * air),
      );
    },
    /** Brings a block into view, its beginning if it is larger than that. */
    reveal({ first, last }, below = 0) {
      const scroller = scrollerOf(containerOf(first) ?? first);
      first.scrollIntoView({ block: "nearest", inline: "nearest" });
      const { bottom, top } = around(boxOf(first), boxOf(last));
      const area = scroller === document.scrollingElement ? { bottom: innerHeight, top: 0 } : boxOf(scroller);
      const [over, under] = [area.top + MARGIN - top, bottom - (area.bottom - MARGIN - below)];
      if (over > 0) scroller.scrollBy(0, -over);
      else if (under > 0) scroller.scrollBy(0, Math.min(under, -over));
    },
    scroll: (point, by) => scrollerOf(document.elementFromPoint(point.x, point.y) ?? document.body).scrollBy(0, by),
    /** What passages.js makes a passage of. */
    quote(block) {
      const what = [whatIs(block), whereIs(block) && `under “${whereIs(block)}”`].filter(Boolean).join(" ");
      const { region } = block;
      const object = () => objectIn(block);
      if (region) return { what, object };
      if (outside(block.first) !== block.first) {
        const known = read([...membersOf(block)]);
        return { what, text: written(known, 0, known.text.length) || undefined, object };
      }
      return { what, range: rangeOf(block), text: sourceOf(block.first), object };
    },
  };
  return api;
};
