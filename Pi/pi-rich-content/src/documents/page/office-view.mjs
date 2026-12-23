import { calculated, notCalculated } from "./calculation.mjs";
import { cellsText, wordsText } from "./office-selection.mjs";

const OOXML = "../@silurus/ooxml/dist";
const LEGACY = "../@silurus/ooxml-legacy-office/dist";
const OPEN = "../@silurus/ooxml-opendocument/dist";

/** The formats that Office itself does not write today come with a source of their own. */
const SOURCES = {
  doc: [`${LEGACY}/doc.mjs`, "legacyDoc"],
  xls: [`${LEGACY}/xls.mjs`, "legacyXls"],
  ppt: [`${LEGACY}/ppt.mjs`, "legacyPpt"],
  odt: [`${OPEN}/odt.mjs`, "odt"],
  ods: [`${OPEN}/ods.mjs`, "ods"],
  odp: [`${OPEN}/odp.mjs`, "odp"],
};

/** For each kind of document its engine, its viewer, and what the viewer calls its pages. */
const KINDS = {
  word: {
    module: "docx",
    engine: "DocxDocument",
    viewer: "DocxScrollViewer",
    from: "fromDocument",
    count: "pageCount",
    top: "topVisiblePage",
    go: "scrollToPage",
  },
  slides: {
    module: "pptx",
    engine: "PptxPresentation",
    viewer: "PptxScrollViewer",
    from: "fromPresentation",
    count: "slideCount",
    top: "topVisibleSlide",
    go: "scrollToSlide",
  },
  sheet: { module: "xlsx", engine: "XlsxWorkbook", viewer: "XlsxViewer", from: "fromWorkbook" },
};
const DELIMITED = new Set(["csv", "tsv"]);
/** A small workbook waits this long for its results; a larger one is shown at once and gets them a moment later. */
const PATIENCE_MS = 1000;
const SMALL_BYTES = 500_000;
/** A sheet that cannot be drawn says so in its place, and nobody has to wait for more. */
const DRAWN_MS = 3000;
const ZOOM_STEP = 1.2;
/** On a wide screen a page that fills it is larger than anyone reads. */
const MAX_FIT = 1.4;
const COLORS = { match: "rgba(255, 213, 74, 0.45)", active: "rgba(255, 145, 0, 0.6)" };

const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** What was changed before is drawn. */
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
/** The most the engine hands out at once; a copy of more ends there. */
const MAX_CELLS = 10_000;

class OfficeView {
  matches;
  note;
  text;
  /** Settles once nothing more will change by itself. */
  settled;
  #viewer;
  #kind;
  #changed;
  #query = "";

  constructor(viewer, { changed, kind, text }) {
    this.#viewer = viewer;
    this.#kind = kind;
    this.#changed = changed;
    this.text = text;
  }

  explain({ note, problems }) {
    this.note = note;
    for (const problem of problems) console.error(problem);
    this.#changed();
  }

  /** Puts the same workbook with more in it over the one on the stage, at the place where the reader is. */
  async replace(book, stage) {
    const [old, before] = [this.#viewer, [...stage.children]];
    const [sheet, offset, scale, query] = [old.sheetIndex, old.getViewportOffset(), old.getScale(), this.#query];
    const layer = stage.appendChild(Object.assign(document.createElement("div"), { className: "layer waiting" }));
    const { viewer, drawn } = book.mount(layer);
    await drawn;
    await viewer.goToSheet(sheet);
    viewer.setScale(scale);
    await viewer.setViewportOffset(offset);
    await nextFrame();
    this.#viewer = viewer;
    this.text = book.text;
    layer.className = "layer";
    old.destroy();
    for (const node of before) node.remove();
    this.#query = "";
    if (query) await this.find(query);
    this.#changed();
  }

  get place() {
    const { count, top } = this.#kind;
    return count && { at: this.#viewer[top] + 1, of: this.#viewer[count] };
  }

  get scale() {
    return this.#viewer.getScale();
  }

  /** In the lines and cells of the document; the text on its page has neither. */
  selection() {
    const chosen = this.#viewer.getSelectionContext?.({ maxCells: MAX_CELLS });
    return chosen?.kind === "range" ? cellsText(chosen.cells) : wordsText();
  }

  zoom(steps) {
    if (steps) this.#viewer.setScale(this.scale * ZOOM_STEP ** steps);
    else this.#viewer.fitWidth();
    this.#changed();
  }

  goTo(page) {
    this.#viewer[this.#kind.go]?.(page - 1);
  }

  async find(query, back) {
    const again = query === this.#query;
    this.#query = query;
    if (!query) {
      this.#viewer.clearFind();
      this.matches = undefined;
    } else {
      const of = again ? (this.matches?.of ?? 0) : (await this.#viewer.findText(query)).length;
      const found = of ? await (back ? this.#viewer.findPrev() : this.#viewer.findNext()) : undefined;
      // Another letter was typed meanwhile.
      if (query !== this.#query) return;
      this.matches = { at: (found?.matchIndex ?? -1) + 1, of };
    }
    this.#changed();
  }
}

/** Text files from China are often in GB 18030; bytes that are no UTF-8 are read as that. */
function decode(bytes) {
  try {
    return { encoding: "utf-8", text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { encoding: "gb18030", text: new TextDecoder("gb18030").decode(bytes) };
  }
}

async function openTable(stage, bytes, { format, options }) {
  const { XlsxSheetViewer } = await import(`${OOXML}/xlsx.mjs`);
  const canvas = document.createElement("canvas");
  // The sheet replaces its canvas with a mounted viewport when constructed.
  stage.replaceChildren(canvas);
  const viewer = new XlsxSheetViewer(canvas, options);
  const { encoding, text } = decode(bytes);
  await viewer.load(bytes, { format, encoding });
  return { viewer, text: async () => text };
}

/** The document, once the password for it is right. */
async function openDocument(Engine, bytes, options, password) {
  for (let secret; ;) {
    try {
      // The engine may keep or move the bytes it is given.
      return await Engine.load(bytes.slice(0), secret === undefined ? options : { ...options, password: secret });
    } catch (error) {
      if (error.code !== "encrypted" && error.code !== "invalid-password") throw error;
      secret = await password(error.code === "invalid-password");
    }
  }
}

/** Reads a document, to be put on the stage. */
async function readOffice(bytes, { format, kind, options, password }) {
  const [module, { math }] = await Promise.all([import(`${OOXML}/${kind.module}.mjs`), import(`${OOXML}/math.mjs`)]);
  const reading = { math };
  if (format in SOURCES) {
    const [source, name] = SOURCES[format];
    reading[name] = (await import(source))[name];
  }
  const opened = await openDocument(module[kind.engine], bytes, reading, password);
  return {
    /** `drawn` settles when there is something to see. */
    mount(container) {
      const first = Promise.withResolvers();
      const viewer = module[kind.viewer][kind.from](container, opened, { ...options, onSheetChange: first.resolve });
      const drawn = kind.count ? opened.waitUntilLayoutComplete?.() : Promise.race([first.promise, after(DRAWN_MS)]);
      return { viewer, drawn };
    },
    // Several companion readers can draw and search the document but cannot export it as Markdown.
    async text() {
      try {
        return await opened.toMarkdown();
      } catch {
        return "Only a picture is available for this document; its text could not be extracted.";
      }
    },
    close: () => opened.destroy(),
  };
}

async function showOffice(stage, office, { changed, kind }) {
  stage.replaceChildren();
  const { drawn, viewer } = office.mount(stage);
  await drawn;
  if (kind.count && viewer.getScale() > MAX_FIT) viewer.setScale(1.25);
  return new OfficeView(viewer, { changed, kind, text: office.text });
}

/** The workbook with its results; whatever goes wrong with them must not keep the file itself from being shown. */
async function readCalculated(bytes, how) {
  const results = await calculated(bytes);
  if (!results?.bytes) return results;
  try {
    return { ...results, book: await readOffice(results.bytes, how) };
  } catch (error) {
    return notCalculated(error.message);
  }
}

/** A workbook without its results gets them here: before it is shown, or a moment later when there are many. */
async function openWorkbook(stage, bytes, how) {
  const calculation = readCalculated(bytes, how);
  // Both at once, since most workbooks are shown as they are.
  const [early, stored] = await Promise.all([
    Promise.race([calculation, after(bytes.byteLength < SMALL_BYTES ? PATIENCE_MS : 0)]),
    readOffice(bytes, how),
  ]);
  const view = await showOffice(stage, early?.book ?? stored, how);
  const add = (results) => {
    if (results?.book) stored.close();
    if (results) view.explain(results);
  };
  if (early) add(early);
  else
    view.settled = calculation.then(async (late) => {
      if (late?.book) await view.replace(late.book, stage);
      add(late);
    });
  return view;
}

export async function openView(stage, { reader, format, source, changed, password }) {
  const kind = KINDS[reader];
  const response = await fetch(source);
  if (!response.ok) throw new Error(await response.text());
  const bytes = await response.arrayBuffer();
  const options = {
    background: "transparent",
    enableTextSelection: true,
    findHighlightColors: COLORS,
    // The toolbar has the zoom.
    showZoomSlider: false,
    onVisiblePageChange: changed,
    onVisibleSlideChange: changed,
    onScaleChange: changed,
  };
  const how = { changed, format, kind, options, password };
  if (DELIMITED.has(format)) {
    const { text, viewer } = await openTable(stage, bytes, how);
    return new OfficeView(viewer, { changed, kind, text });
  }
  if (reader === "sheet" && !(format in SOURCES)) return openWorkbook(stage, bytes, how);
  return showOffice(stage, await readOffice(bytes, how), how);
}
