import { calculated, notCalculated } from "./calculation.mjs";
import { CellBlocks } from "./cell-blocks.mjs";
import { OfficePages } from "./office-pages.mjs";
import { around, rangeName, selectionOf } from "./office-selection.mjs";
import { textOf, wordsOf } from "./office-text.mjs";
import { PageBlocks } from "./page-blocks.mjs";
import { SheetGrid } from "./sheet-grid.mjs";
import { goToPlace, placeIn } from "./view.mjs";
import { WholeValue } from "./whole-value.mjs";
import { ZipReader } from "./zip-reader.mjs";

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
    index: "data-page-index",
    go: "scrollToPage",
  },
  slides: {
    module: "pptx",
    engine: "PptxPresentation",
    viewer: "PptxScrollViewer",
    from: "fromPresentation",
    count: "slideCount",
    top: "topVisibleSlide",
    index: "data-slide-index",
    go: "scrollToSlide",
  },
  sheet: { module: "xlsx", engine: "XlsxWorkbook", viewer: "XlsxViewer", from: "fromWorkbook" },
};
/** A small workbook waits this long for its results; a larger one is shown at once and gets them a moment later. */
const PATIENCE_MS = 1000;
const SMALL_BYTES = 500_000;
const SHORT_WORD_XML = 32 * 1024;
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
  #book;
  #stage;
  #kind;
  #changed;
  #query = "";
  #initial;
  #activate;
  #opening = false;
  #whole;
  #blocks;

  constructor(viewer, book, { changed, format, kind, activate }, stage) {
    this.#viewer = viewer;
    this.#kind = kind;
    this.#initial = viewer.getScale();
    this.#changed = changed;
    this.#activate = activate;
    this.#stage = stage;
    this.text = book.text;
    this.#book = book;
    this.unit = kind === KINDS.slides ? "Slide" : "Page";
    if (kind.count) this.words = wordsOf(format, book, this);
    if (kind === KINDS.sheet) {
      this.#whole = new WholeValue(stage.firstElementChild);
      book.chose = () => this.#showWhole();
      this.cell = (ref) => {
        this.#viewer.setSelection(ref);
        this.#viewer.scrollToCell(ref, { align: "center" }).catch((error) => this.#problem(error));
      };
      this.parts = () => [
        { title: "Sort and filter this sheet", go: () => this.#showTable(this.#viewer.sheetIndex) },
        ...this.#viewer.sheetNames.map((title, i) => ({
          title,
          go: () => this.#viewer.goToSheet(i).catch((error) => this.#problem(error)),
        })),
      ];
    }
  }

  #problem(error) {
    this.explain({ note: { text: error.message, title: error.message }, problems: [error.message] });
  }

  /** Brings the table a passage is from to the front. */
  other({ table }) {
    const index = this.#viewer.sheetNames?.indexOf(table) ?? -1;
    if (index >= 0) this.#showTable(index);
  }

  #showTable(index) {
    if (this.#opening) return;
    this.#opening = true;
    this.#table(index)
      .catch((error) => this.#problem(error))
      .finally(() => (this.#opening = false));
  }

  async #table(index) {
    await this.settled;
    const [{ Table }, data] = await Promise.all([import("./table-view.mjs"), this.#book.table(index)]);
    const layer = document.createElement("div");
    layer.className = "layer sheet-data";
    const table = new Table(layer, { changed: this.#changed }, [data]);
    const back = document.createElement("button");
    back.textContent = "Back to sheet";
    back.onclick = () => {
      table.dispose();
      layer.remove();
      this.#activate(this);
    };
    Object.assign(table, { layer: `table ${data.name}`, other: () => back.click() });
    layer.querySelector(".tools").prepend(back);
    this.#stage.append(layer);
    this.#activate(table);
  }

  /** A cell shows as much of its text as it has room for; what does not fit is said below the sheet. */
  #showWhole() {
    const { areas: [area, ...more] = [], range } = this.#selected(1) ?? {};
    const isOne = area && !more.length && area.top === area.bottom && area.left === area.right;
    const [cell] = isOne ? range.cells : [];
    const box = cell?.displayText && this.#viewer.getCellViewportRect(cell.address);
    if (!box) return this.#whole.hide();
    this.#whole.showCell(rangeName(area), cell, box, this.scale);
  }

  #selected(maxCells = MAX_CELLS) {
    const range = this.#viewer.getSelectionContext?.({ maxCells });
    const selected = range?.kind === "range" ? selectionOf(range) : undefined;
    return selected && { ...selected, range };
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
    this.#book = book;
    layer.className = "layer";
    old.destroy();
    book.chose = () => this.#showWhole();
    this.#whole.follow(layer);
    for (const node of before) if (node.isConnected && node !== layer.nextSibling) node.remove();
    this.#query = "";
    if (query) await this.find(query);
    this.#changed();
  }

  get place() {
    const { count, top } = this.#kind;
    return count && { at: this.#viewer[top] + 1, of: this.#viewer[count] };
  }

  #part(page) {
    return this.#stage.querySelector(`[${this.#kind.index}="${page}"]`);
  }

  #scroller(part) {
    return this.#kind === KINDS.word ? part.parentElement.parentElement : part.parentElement;
  }

  get spot() {
    const { scale } = this;
    const viewer = this.#viewer;
    if (this.#kind === KINDS.sheet) return { sheet: viewer.sheetIndex, offset: viewer.getViewportOffset(), scale };
    const page = viewer[this.#kind.top];
    const part = this.#part(page);
    return part && { page, ...placeIn(this.#scroller(part), part), scale };
  }

  async goBack(spot) {
    const viewer = this.#viewer;
    if (this.#kind === KINDS.sheet) {
      if (!(spot.sheet < viewer.sheetNames.length)) return;
      if (spot.sheet !== viewer.sheetIndex) await viewer.goToSheet(spot.sheet);
      viewer.setScale(spot.scale);
      await viewer.setViewportOffset(spot.offset);
      return;
    }
    if (!(spot.page < viewer[this.#kind.count])) return;
    viewer.setScale(spot.scale);
    viewer[this.#kind.go](spot.page, { behavior: "auto" });
    // The engine draws the page only after it has come into view.
    const end = performance.now() + DRAWN_MS;
    do {
      await nextFrame();
      const part = this.#part(spot.page);
      if (part) return goToPlace(this.#scroller(part), () => this.#part(spot.page), spot);
    } while (performance.now() < end);
  }

  get scale() {
    return this.#viewer.getScale();
  }

  /** The cells an answer is about: a sheet is a picture without any text to select. */
  chosen() {
    const selected = this.#selected();
    if (!selected) return undefined;
    const { areas, range, text } = selected;
    const [first, ...more] = areas;
    const place = `${range.sheetName}!${areas.map(rangeName).join(",")}`;
    return { text, place, anchor: JSON.stringify({ sheet: range.sheetIndex, ...first, more }) };
  }

  /** What one can choose here as a whole, see block-set.d.mts. */
  get blocks() {
    if (this.#blocks) return this.#blocks;
    const now = () => ({ viewer: this.#viewer, book: this.#book });
    this.#blocks = this.#kind.count
      ? new PageBlocks(new OfficePages(now, this.#stage, this.unit.toLowerCase()))
      : new CellBlocks(new SheetGrid(now, this.#stage));
    return this.#blocks;
  }

  /** The way back from an answer to its cells. */
  async choose({ at, sheet, top, left, bottom, right, more = [], element }) {
    if (at) this.blocks.reveal(at);
    if (sheet === undefined) return;
    if (sheet !== this.#viewer.sheetIndex) await this.#viewer.goToSheet(sheet);
    if (element) return;
    const areas = [{ top, left, bottom, right }, ...more].map((area) => ({ kind: "cells", ...area }));
    const first = { row: top, col: left };
    this.#viewer.setSelection({ areas, activeAreaIndex: 0, activeCell: first, extensionAnchor: first });
    await this.#viewer.scrollToCell(rangeName({ top, left, bottom: top, right: left }), { align: "center" });
  }

  rects({ at, sheet, top, left, bottom, right, more = [], ...block }) {
    if (at) return this.blocks.rects(at);
    if (sheet !== this.#viewer.sheetIndex) return [];
    if (block.element) return this.blocks.rects({ state: sheet, ...block });
    // The viewer counts from its own corner, and says where a cell is also when it is out of view.
    const { x, y } = this.#stage.getBoundingClientRect();
    const boxOf = (row, col) => {
      const cell = this.#viewer.getCellViewportRect({ row, col });
      return cell && new DOMRect(x + cell.x, y + cell.y, cell.width, cell.height);
    };
    return [{ top, left, bottom, right }, ...more].flatMap((area) => {
      const [first, last] = [boxOf(area.top, area.left), boxOf(area.bottom, area.right)];
      return first && last ? [around(first, last)] : [];
    });
  }

  zoom(steps) {
    if (steps) this.#viewer.setScale(this.scale * ZOOM_STEP ** steps);
    else this.#viewer.setScale(this.#initial);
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

/** Short documents finish as soon as a provisional layout and avoid painting it twice. Compressed
 * size alone is misleading: a long list of similar paragraphs packs into a few kilobytes. */
function progressive(bytes, format, kind) {
  if (format !== "docx" || bytes.byteLength > SHORT_WORD_XML) return !!kind.count;
  try {
    const part = new ZipReader(new Uint8Array(bytes)).entries.find(({ name }) => name === "word/document.xml");
    return !part || part.expanded > SHORT_WORD_XML;
  } catch {
    // Only the engine can decide whether an unusual or encrypted package is readable.
    return true;
  }
}

/** Reads a document, to be put on the stage. */
async function readOffice(bytes, { format, kind, options, password, module, math }) {
  // The main renderer still parses in a worker. The separate worker-mode canvas builds are not shipped.
  const reading = { math, mode: "main", progressiveLayout: progressive(bytes, format, kind) };
  if (format in SOURCES) {
    const [source, name] = SOURCES[format];
    reading[name] = (await import(source))[name];
  }
  const opened = await openDocument(module[kind.engine], bytes, reading, password);
  const book = {
    /** The user chose other cells of a sheet. */
    chose: undefined,
    /** `drawn` settles when there is something to see. */
    mount(container) {
      const first = Promise.withResolvers();
      const viewer = module[kind.viewer][kind.from](container, opened, {
        ...options,
        onSheetChange() {
          first.resolve();
          options.onSheetChange();
        },
        ...(kind.count ? {} : { onSelectionStateChange: () => book.chose?.() }),
      });
      if (kind.count) return { viewer, settled: opened.waitUntilLayoutComplete() };
      return { viewer, drawn: Promise.race([first.promise, after(DRAWN_MS)]) };
    },
    markdown: () => opened.toMarkdown(),
    text: () => textOf(book),
    /** What lies on a page or slide besides its words, each with its place in parts of that. */
    async elementsOf(page) {
      if (opened.collectSlideElements) {
        const { slideHeight, slideWidth } = opened;
        const elements = await opened.collectSlideElements(page);
        return elements.map((element) => {
          const { height, width, x, y } = element.bounds;
          return {
            ...element,
            box: [x / slideWidth, y / slideHeight, (x + width) / slideWidth, (y + height) / slideHeight],
          };
        });
      }
      const { heightPt, widthPt } = opened.pageSize(page);
      const elements = await opened.collectPageElements(page);
      return elements.map((element) => {
        const { heightPt: high, widthPt: wide, xPt, yPt } = element.bounds;
        return { ...element, box: [xPt / widthPt, yPt / heightPt, (xPt + wide) / widthPt, (yPt + high) / heightPt] };
      });
    },
    sheet: (index) => opened.getWorksheet(index),
    cellText: (sheet, cell) => opened.cellText(sheet, cell),
    async table(index) {
      const sheet = await opened.getWorksheet(index);
      const [rows, lines] = [[], []];
      let width = 0;
      for (const source of sheet.rows) {
        if (source.hidden || !source.cells.length) continue;
        const row = [];
        for (const cell of source.cells) {
          if (cell.col > 256 || rows.length >= 100_000) throw new Error("This sheet is too large for a table view.");
          if (sheet.colHidden?.[cell.col]) continue;
          row[cell.col - 1] = opened.cellText(sheet, cell);
        }
        width = Math.max(width, row.length);
        rows.push(row);
        lines.push(source.index);
      }
      if (!width || width * rows.length > 1_000_000) throw new Error("Expected a sheet with 1 to 1,000,000 cells.");
      const [names, head] = [rows.shift(), lines.shift()];
      const columns = Array.from({ length: width }, (_, i) => names[i] ?? "");
      return { columns, rows, name: sheet.name, head, lines };
    },
    close: () => opened.destroy(),
  };
  return book;
}

async function showOffice(stage, office, how) {
  const { kind } = how;
  stage.replaceChildren();
  // What a sheet says below itself takes its room from this one.
  const container = kind.count
    ? stage
    : stage.appendChild(Object.assign(document.createElement("div"), { className: "layer" }));
  const { drawn, viewer, settled } = office.mount(container);
  await drawn;
  if (kind.count && viewer.getScale() > MAX_FIT) viewer.setScale(1.25);
  const view = new OfficeView(viewer, office, how, stage);
  view.settled = settled;
  return view;
}

/** The workbook with its results; whatever goes wrong with them must not keep the file itself from being shown. */
async function readCalculated(calculation, how) {
  const results = await calculation;
  if (!results?.bytes) return results;
  try {
    return { ...results, book: await readOffice(results.bytes, how) };
  } catch (error) {
    return notCalculated(error.message);
  }
}

/** A workbook without its results gets them here: before it is shown, or a moment later when there are many. */
async function openWorkbook(stage, bytes, how, results) {
  const calculation = readCalculated(results, how);
  const early =
    bytes.byteLength < SMALL_BYTES
      ? await Promise.race([calculation.then((value) => ({ value })), after(PATIENCE_MS)])
      : undefined;
  const book = early?.value?.book ?? (await readOffice(bytes, how));
  const view = await showOffice(stage, book, how);
  if (early?.value) view.explain(early.value);
  if (!early)
    view.settled = calculation.then(async (late) => {
      if (late?.book) {
        await view.replace(late.book, stage);
        book.close();
      }
      if (late) view.explain(late);
    });
  return view;
}

async function sourceBytes(source, calculate) {
  const response = await fetch(source);
  if (!response.ok) throw new Error(await response.text());
  const bytes = await response.arrayBuffer();
  return { bytes, calculation: calculate ? calculated(bytes) : undefined };
}

export async function openView(stage, { reader, format, source, changed, password, activate }) {
  const kind = KINDS[reader];
  const [{ bytes, calculation }, module, { math }] = await Promise.all([
    sourceBytes(source, reader === "sheet" && !(format in SOURCES)),
    import(`${OOXML}/${kind.module}.mjs`),
    import(`${OOXML}/math.mjs`),
  ]);
  const options = {
    background: "transparent",
    enableTextSelection: true,
    findHighlightColors: COLORS,
    // The toolbar has the zoom.
    showZoomSlider: false,
    onVisiblePageChange: changed,
    onVisibleSlideChange: changed,
    onScaleChange: changed,
    onSheetChange: changed,
    onViewportChange: changed,
  };
  const how = { changed, format, kind, options, password, module, math, activate };
  if (calculation) return openWorkbook(stage, bytes, how, calculation);
  return showOffice(stage, await readOffice(bytes, how), how);
}
