import { Article } from "./article.mjs";
import { paragraphsOf } from "./pdf-lines.mjs";
import { node } from "./view.mjs";

/** Millimeters and points aside: PDF.js draws at 100 % so many CSS pixels for a point. */
const POINT = 96 / 72;
/** Pages that tell how large the letters of a document are. */
const SAMPLE = 5;
/** Letters so much larger than the others are a title. */
const TITLE = 1.2;
const CHAPTER = 1.5;

const itemsOf = async (pdf, page) => (await (await pdf.getPage(page)).getTextContent()).items;
const tallnessOf = ({ height, transform }) => height || Math.hypot(transform[2], transform[3]);

/** The size of most letters in CSS pixels at 100 %; undefined where there are none, as in a scan. */
export async function letterSize(pdf) {
  const sizes = new Map();
  for (let page = 1; page <= Math.min(SAMPLE, pdf.numPages); page++)
    for (const item of await itemsOf(pdf, page)) {
      const size = Math.round(tallnessOf(item) * 2) / 2;
      if (item.str.trim()) sizes.set(size, (sizes.get(size) ?? 0) + item.str.length);
    }
  const [most] = [...sizes].sort((a, b) => b[1] - a[1]);
  return most && most[0] * POINT;
}

const pieceOf = (item) => {
  const { str: text, transform, width } = item;
  const [height, left, bottom] = [tallnessOf(item), transform[4], -transform[5]];
  return { bottom, height, left, right: left + width, text, top: bottom - height };
};

/** The words of a PDF in lines as wide as the window. A page is read when it comes near, and all of them for a search. */
export class PdfText extends Article {
  unit = "Page";
  #pdf;
  #size;
  #pages;
  #read = [];

  constructor(stage, options, pdf, size) {
    const pages = Array.from({ length: pdf.numPages }, (_, i) => ({ title: "Page " + (i + 1), body: node("section") }));
    super(stage, options, pages);
    [this.#pdf, this.#size, this.#pages] = [pdf, size, pages];
    const near = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries)
          if (isIntersecting) void this.fill(Number(target.dataset.page));
      },
      { root: this.root, rootMargin: "100% 0px" },
    );
    for (const [i, { body }] of pages.entries()) {
      body.dataset.page = i + 1;
      near.observe(body);
    }
  }

  fill(page) {
    return (this.#read[page] ??= itemsOf(this.#pdf, page).then(
      (items) => {
        const paragraphs = paragraphsOf(items.map(pieceOf)).map(({ height, text }) => {
          const scale = (height * POINT) / this.#size;
          return node(scale > CHAPTER ? "h2" : scale > TITLE ? "h3" : "p", "", text);
        });
        this.#pages[page - 1].body.replaceChildren(
          ...(paragraphs.length ? paragraphs : [node("p", "address", "This page has no words of its own.")]),
        );
      },
      (error) => this.failed(error),
    ));
  }

  async find(query, back) {
    if (query && query !== this.query) await Promise.all(this.#pages.map((_, i) => this.fill(i + 1)));
    super.find(query, back);
  }
}
