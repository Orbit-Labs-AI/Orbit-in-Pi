import * as pdfjs from "../pdfjs-dist/build/pdf.min.mjs";
import { PageBlocks } from "./page-blocks.mjs";
import { letters } from "./pdf-lines.mjs";
import { PdfPages } from "./pdf-pages.mjs";
import { letterSize, PdfText } from "./pdf-text.mjs";
import { goToPlace, partOnTop, placeIn } from "./view.mjs";

// The viewer's parts read the library from here instead of importing it.
globalThis.pdfjsLib = pdfjs;

const FILES = new URL("../pdfjs-dist/", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${FILES}build/pdf.worker.min.mjs`;

/** Read in pieces of this size, and only those a visible page needs: a scan of a gigabyte opens like a letter. */
const CHUNK_BYTES = 1 << 18;

/** What a model without eyes gets to read. */
const TEXT_PAGES = 5;

class PdfView {
  /** What is copied and quoted has the letters somebody typed. */
  letters = letters;
  matches;
  #pdf;
  #viewer;
  #bus;
  #query = "";
  #blocks;

  /** `letters` is the size of most of them in CSS pixels at 100 %, if it has any. */
  constructor(pdf, viewer, bus, { changed, letters }) {
    this.#pdf = pdf;
    this.#viewer = viewer;
    this.#bus = bus;
    if (letters)
      this.words = {
        size: () => letters * this.scale,
        open: (stage, options) => new PdfText(stage, options, pdf, letters),
      };
    bus.on("pagechanging", changed);
    bus.on("scalechanging", changed);
    const count = ({ matchesCount: { current, total } }) => {
      this.matches = this.#query ? { at: current, of: total } : undefined;
      changed();
    };
    bus.on("updatefindmatchescount", count);
    bus.on("updatefindcontrolstate", count);
  }

  async text() {
    const pages = [];
    for (let page = 1; page <= Math.min(TEXT_PAGES, this.#pdf.numPages); page++) {
      const { items } = await (await this.#pdf.getPage(page)).getTextContent();
      pages.push(letters(items.map(({ hasEOL, str }) => str + (hasEOL ? "\n" : "")).join("")));
    }
    return pages.join("\n\n");
  }

  get place() {
    return { at: this.#viewer.currentPageNumber, of: this.#viewer.pagesCount };
  }

  get scale() {
    return this.#viewer.currentScale;
  }

  zoom(steps) {
    if (steps) this.#viewer.updateScale({ steps });
    else this.#viewer.currentScaleValue = "auto";
  }

  goTo(page) {
    this.#viewer.scrollPageIntoView({ pageNumber: page });
  }

  /** What one can choose here as a whole, see block-set.d.mts. */
  get blocks() {
    return (this.#blocks ??= new PageBlocks(new PdfPages(this.#viewer, this.#viewer.container)));
  }

  rects({ at }) {
    return this.blocks.rects(at);
  }

  choose({ at }) {
    this.blocks.reveal(at);
  }

  get spot() {
    const { container, currentScaleValue: scale, viewer } = this.#viewer;
    const page = partOnTop(container, [...viewer.children]);
    return { page, ...placeIn(container, viewer.children[page]), scale };
  }

  async goBack(spot) {
    const { container, viewer } = this.#viewer;
    if (spot.scale !== this.#viewer.currentScaleValue) this.#viewer.currentScaleValue = spot.scale;
    await goToPlace(container, () => viewer.children[spot.page], spot);
  }

  find(query, findPrevious) {
    const again = query === this.#query;
    this.#query = query;
    if (!query) this.#bus.dispatch("findbarclose", { source: this });
    else
      this.#bus.dispatch("find", { source: this, type: again ? "again" : "", query, findPrevious, highlightAll: true });
  }
}

// PDF.js normally requests the whole response first to discover whether ranges work. Chrome has to hold
// that response in a single message, so ask for a range from the first byte instead.
async function pdfSource(source, failed) {
  const read = async (start, end) => {
    const response = await fetch(source, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (!response.ok) throw new Error(await response.text());
    const data = new Uint8Array(await response.arrayBuffer());
    const size = Number(response.headers.get("content-range")?.split("/")[1] ?? data.length);
    return { data, size };
  };
  const { data, size } = await read(0, CHUNK_BYTES);
  if (size === data.length) return { data };
  const range = new pdfjs.PDFDataRangeTransport(size, data);
  range.requestDataRange = async (begin, end) => {
    try {
      const bytes = new Uint8Array(end - begin);
      for (let next = begin; next < end;) {
        const part = await read(next, Math.min(end, next + CHUNK_BYTES));
        if (part.size !== size || !part.data.length) throw new Error("The document changed. Reload it.");
        bytes.set(part.data, next - begin);
        next += part.data.length;
      }
      range.onDataRange(begin, bytes);
    } catch (error) {
      failed(error);
    }
  };
  return { range };
}

async function viewerParts() {
  const style = Object.assign(document.createElement("link"), {
    rel: "stylesheet",
    href: `${FILES}web/pdf_viewer.css`,
  });
  const ready = new Promise((resolve) => (style.onload = style.onerror = resolve));
  document.head.prepend(style);
  const [parts] = await Promise.all([import("../pdfjs-dist/web/pdf_viewer.mjs"), ready]);
  return parts;
}

async function readPdf({ source, password, failed, data }) {
  const input = data
    ? { data }
    : await pdfSource(source, (error) => {
        failed(error);
        void task.destroy();
      });
  const task = pdfjs.getDocument({
    ...input,
    rangeChunkSize: CHUNK_BYTES,
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: `${FILES}cmaps/`,
    standardFontDataUrl: `${FILES}standard_fonts/`,
    wasmUrl: `${FILES}wasm/`,
    iccUrl: `${FILES}iccs/`,
    useWorkerFetch: false,
  });
  task.onPassword = async (answer, reason) => {
    answer(await password(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD));
  };
  return task.promise;
}

export async function openView(stage, options) {
  const { changed } = options;
  const [pdf, { EventBus, PDFFindController, PDFLinkService, PDFViewer }] = await Promise.all([
    readPdf(options),
    viewerParts(),
  ]);
  const container = Object.assign(document.createElement("div"), { className: "scroller" });
  const pages = container.appendChild(Object.assign(document.createElement("div"), { className: "pdfViewer" }));
  stage.replaceChildren(container);
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 });
  const findController = new PDFFindController({ eventBus, linkService });
  const viewer = new PDFViewer({ container, viewer: pages, eventBus, linkService, findController });
  linkService.setViewer(viewer);
  const ready = new Promise((resolve) => eventBus.on("pagesinit", resolve, { once: true }));
  const drawn = new Promise((resolve) => eventBus.on("pagerendered", resolve, { once: true }));
  viewer.setDocument(pdf);
  linkService.setDocument(pdf);
  await ready;
  viewer.currentScaleValue = "auto";
  new ResizeObserver(() => {
    // Setting a named scale such as "auto" again measures the new width.
    const { currentScaleValue } = viewer;
    if (Number.isNaN(Number(currentScaleValue))) viewer.currentScaleValue = currentScaleValue;
  }).observe(container);
  const [letters] = await Promise.all([letterSize(pdf), drawn]);
  return new PdfView(pdf, viewer, eventBus, { changed, letters });
}
