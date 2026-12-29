import { boxOf, pageAt, PageItems, scrollerOf } from "./page-items.mjs";

const RUN = "[data-ooxml-selection-run]";
const KINDS = { chart: "chart", image: "picture", media: "video", picture: "picture", table: "table" };

/** The pages of a Word document or the slides of a presentation, for PageBlocks. */
export class OfficePages {
  #now;
  #stage;
  #name;
  #items;
  /** What the engine says of a page besides its words: pictures, charts, tables. Null while it is on its way. */
  #drawings = new Map();

  constructor(now, stage, unit) {
    this.#now = now;
    this.#stage = stage;
    this.unit = unit;
    this.#name = `${unit}Index`;
    const read = unit === "slide" ? slideItems : wordItems;
    this.#items = new PageItems((element, _layer, drawings) => read(element, drawings ?? []));
    this.#askDrawn();
    new MutationObserver(() => this.#askDrawn()).observe(stage, { childList: true, subtree: true });
  }

  /** A finger points only once: pictures and charts have to be known as soon as their page is drawn. */
  #askDrawn() {
    for (const { dataset } of this.#drawn) this.#drawingsOf(Number(dataset[this.#name]));
  }

  get count() {
    const { viewer } = this.#now();
    return viewer.pageCount ?? viewer.slideCount;
  }

  get #drawn() {
    return [...this.#stage.querySelectorAll(`[data-${this.unit}-index]`)];
  }

  get scroller() {
    return scrollerOf(this.#drawn[0] ?? this.#stage);
  }

  elementOf(page) {
    return this.#drawn.find(({ dataset }) => Number(dataset[this.#name]) === page);
  }

  pageAt(point) {
    const page = pageAt(this.#drawn, point);
    return page && Number(page.dataset[this.#name]);
  }

  itemsOf(page) {
    const element = this.elementOf(page);
    const layer = element?.querySelector("[data-overlay=text]") ?? element;
    return this.#items.of(page, element, layer, this.#drawingsOf(page)) ?? [];
  }

  isKnown(page) {
    return this.#items.of(page) !== undefined || !!this.elementOf(page);
  }

  goTo(page) {
    this.#now().viewer[this.unit === "slide" ? "scrollToSlide" : "scrollToPage"](page);
  }

  #drawingsOf(page) {
    const known = this.#drawings.get(page);
    if (known !== undefined) return known ?? undefined;
    this.#drawings.set(page, null);
    this.#now()
      .book.elementsOf(page)
      .then(
        (elements) => this.#drawings.set(page, elements),
        () => undefined,
      );
    return undefined;
  }
}

/** Runs of words that belong together, in their order. */
function groupsOf(element, keyOf) {
  const groups = [];
  for (const run of element.querySelectorAll(RUN)) {
    const key = keyOf(run.dataset);
    if (groups.at(-1)?.key === key) groups.at(-1).nodes.push(run);
    else groups.push({ key, nodes: [run] });
  }
  return groups;
}

function wordItems(page, drawings) {
  const paragraphs = groupsOf(page, ({ sourcePath, sourceStoryInstance }) => `${sourceStoryInstance} ${sourcePath}`);
  const items = paragraphs.map(({ nodes }) => {
    const { sourcePath, sourceStory } = nodes[0].dataset;
    const path = JSON.parse(sourcePath ?? "[]");
    const kind = sourceStory && sourceStory !== "body" ? sourceStory : "paragraph";
    return { box: boxOf(page, nodes), kind, nodes, ...(path.length > 3 ? { cell: path.slice(0, 3) } : {}) };
  });
  for (const { box, elementType, text } of drawings) {
    // The words of a text box are there already.
    if (elementType === "shape") continue;
    const at = items.findIndex((item) => item.box[1] >= box[1]);
    items.splice(at < 0 ? items.length : at, 0, { box, kind: KINDS[elementType] ?? elementType, text: text ?? "" });
  }
  return items;
}

function slideItems(slide, drawings) {
  const shapes = new Map(
    groupsOf(slide, ({ elementIndex, elementOrigin }) => `${elementOrigin} ${elementIndex}`).map(({ key, nodes }) => [
      key,
      nodes,
    ]),
  );
  const items = [...shapes].map(([key, nodes]) => ({ box: boxOf(slide, nodes), key, kind: "text", nodes }));
  for (const { box, elementIndex, elementType, name, origin, text } of drawings) {
    // What every slide has, such as its background, is no part of this one.
    if (origin !== "slide" && origin !== "unknown") continue;
    const kind = KINDS[elementType] ?? "shape";
    const known = items.find(({ key }) => key === `${origin} ${elementIndex}`);
    if (known) Object.assign(known, { box, kind: kind === "shape" ? "text" : kind });
    else items.push({ box, kind, title: kind === "shape" ? "" : name, text: text ?? "" });
  }
  // One reads from top to bottom, and what stands at one height from left to right.
  return items.sort((a, b) => (Math.abs(a.box[1] - b.box[1]) < 0.03 ? a.box[0] - b.box[0] : a.box[1] - b.box[1]));
}
