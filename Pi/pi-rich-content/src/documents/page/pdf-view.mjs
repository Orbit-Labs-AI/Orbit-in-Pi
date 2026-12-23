import * as pdfjs from "../pdfjs-dist/build/pdf.min.mjs";

// The viewer's parts read the library from here instead of importing it.
globalThis.pdfjsLib = pdfjs;
const { EventBus, PDFFindController, PDFLinkService, PDFViewer } = await import("../pdfjs-dist/web/pdf_viewer.mjs");

const FILES = new URL("../pdfjs-dist/", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${FILES}build/pdf.worker.min.mjs`;

/** Read in pieces of this size, and only those a visible page needs: a scan of a gigabyte opens like a letter. */
const CHUNK_BYTES = 1 << 20;

/** What a model without eyes gets to read. */
const TEXT_PAGES = 5;

class PdfView {
  matches;
  #pdf;
  #viewer;
  #bus;
  #query = "";

  constructor(pdf, viewer, bus, changed) {
    this.#pdf = pdf;
    this.#viewer = viewer;
    this.#bus = bus;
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
      pages.push(items.map(({ hasEOL, str }) => str + (hasEOL ? "\n" : "")).join(""));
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
    else this.#viewer.currentScaleValue = this.#viewer.currentScaleValue === "page-width" ? "auto" : "page-width";
  }

  goTo(page) {
    this.#viewer.scrollPageIntoView({ pageNumber: page });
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

export async function openView(stage, { source, changed, password, failed }) {
  const input = await pdfSource(source, (error) => {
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
  const pdf = await task.promise;
  const style = Object.assign(document.createElement("link"), {
    rel: "stylesheet",
    href: `${FILES}web/pdf_viewer.css`,
  });
  document.head.prepend(style);
  await new Promise((resolve) => (style.onload = style.onerror = resolve));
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
  await drawn;
  return new PdfView(pdf, viewer, eventBus, changed);
}
