import { boxOf, pageAt, PageItems, scrollerOf } from "./page-items.mjs";
import { paragraphsOf } from "./pdf-lines.mjs";

/** The pages of a PDF, for PageBlocks. Such a file knows only where letters stand, so lines close to one another are a paragraph. */
export class PdfPages {
  unit = "page";
  #viewer;
  #items = new PageItems(readPage);

  constructor(viewer, scroller) {
    this.#viewer = viewer;
    this.scroller = scrollerOf(scroller);
  }

  get count() {
    return this.#viewer.pagesCount;
  }

  elementOf(page) {
    return this.scroller.querySelector(`.page[data-page-number="${page + 1}"]`) ?? undefined;
  }

  pageAt(point) {
    const page = pageAt(this.scroller.querySelectorAll(".page"), point);
    return page && Number(page.dataset.pageNumber) - 1;
  }

  itemsOf(page) {
    const element = this.elementOf(page);
    return this.#items.of(page, element, element?.querySelector(".textLayer") ?? undefined) ?? [];
  }

  isKnown(page) {
    return !!this.elementOf(page)?.querySelector(".textLayer") || this.#items.of(page) !== undefined;
  }

  goTo(page) {
    this.#viewer.scrollPageIntoView({ pageNumber: page + 1 });
  }
}

function readPage(page, layer) {
  const nodes = [...layer.querySelectorAll(":is(:scope, .markedContent) > span:not(.markedContent)")];
  const pieces = nodes.map((node) => {
    const { bottom, height, left, right, top } = node.getBoundingClientRect();
    return { bottom, height, left, node, right, text: node.textContent, top };
  });
  return paragraphsOf(pieces).map(({ pieces, text }) => {
    const nodes = pieces.map(({ node }) => node);
    return { box: boxOf(page, nodes), kind: "paragraph", nodes, text };
  });
}
