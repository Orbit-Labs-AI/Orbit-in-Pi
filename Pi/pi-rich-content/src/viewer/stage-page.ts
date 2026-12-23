import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import {
  CURSOR_MARKER,
  decodeKittyPrintable,
  isKeyRelease,
  isKeyRepeat,
  matchesKey,
  parseKey,
  type KeyId,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { Pointer } from "../browser/page-input.ts";
import { pageInput } from "../browser/page-keys.ts";
import type { FilePage } from "../browser/page.ts";
import type { PageBrowser } from "../browser/pages.ts";
import { displayPath } from "../files/names.ts";
import { plural } from "../kit/text.ts";
import { KittySlot } from "../terminal/kitty-slot.ts";
import { markCell } from "../terminal/kitty.ts";
import type { Area } from "./camera.ts";
import { cellPixels, pageScale } from "./cells.ts";
import { PagePointer } from "./page-pointer.ts";
import { messageRows, type Stage, type StageButton, type StageHost, type StageQuestion } from "./stage.ts";

interface PageStageOptions {
  readonly path: string;
  readonly terminal: { write(text: string): void; readonly kittyProtocolActive?: boolean };
  readonly pages: PageBrowser;
}

/** Frames stay below this many pixels; a larger screen shows them slightly enlarged. */
const MAX_PIXELS = 6_000_000;
const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 2] as const;
const RELOAD_MS = 150;
/** A terminal knows the cells of a page by numbers, and there are only so many. */
const MAX_CELLS = 297;
/** Who says yes with a key has had this long to read which address the page wants to open. */
const READING_MS = 1000;

const KEYS = { isKeyRelease, isKeyRepeat, parseKey, decodeKittyPrintable };
const QUIET: TuiMouseEventResult = { handled: true, render: false };

interface Fit {
  readonly columns: number;
  readonly rows: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly width: number;
  readonly height: number;
}

function pageArea(area: Area): Area & { left: number } {
  const columns = Math.min(area.columns, MAX_CELLS);
  const rows = Math.min(area.rows, MAX_CELLS);
  return { columns, rows, left: Math.floor((area.columns - columns) / 2) };
}

function fitOf({ columns, rows }: Area, zoom: number): Fit {
  const { cellWidth, cellHeight } = cellPixels();
  const width = columns * cellWidth;
  const height = rows * cellHeight;
  const density = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
  const scale = pageScale() * zoom;
  return {
    columns,
    rows,
    widthPx: Math.round(width * density),
    heightPx: Math.round(height * density),
    width: Math.max(1, Math.round(width / scale)),
    height: Math.max(1, Math.round(height / scale)),
  };
}

function whyNot(error: unknown): string {
  const said = error instanceof Error ? error.message : "";
  if (/browser is required|absolute path/.test(said))
    return "Pages and documents need an installed Chrome or Chromium to show here.\nThe button above opens the file outside Pi instead.";
  if (/does not respond/.test(said))
    return "The page does not respond: a script may be running in an endless loop.\nReload tries it again.";
  return "The page could not be opened. Reload tries it again.";
}

/** A page in use: Chrome's frames fill the stage, and the mouse and keys go to the page. */
export class PageStage implements Stage {
  readonly takesKeys = true;
  readonly #host: StageHost;
  readonly #options: PageStageOptions;
  readonly #slot: KittySlot;
  readonly #pointer: PagePointer;
  #zoom = 1;
  #fit: Fit | undefined;
  #page: FilePage | undefined;
  #message: string | undefined = "Opening…";
  #cells: { readonly key: string; readonly rows: readonly string[] } | undefined;
  /** Opening, resizing and reloading happen one after another, each with the latest size. */
  #work: Promise<void> = Promise.resolve();
  #busy = false;
  #watcher: FSWatcher | undefined;
  #reload: ReturnType<typeof setTimeout> | undefined;
  /** The first half of a character like an emoji: Pi hands typed text over in units of 16 bits. */
  #half = "";
  #disposed = false;
  #placed: () => void = () => undefined;
  /** Settles once the page was on screen, or could not be opened. */
  readonly #ready = new Promise<void>((resolve) => {
    this.#placed = resolve;
  });

  constructor(host: StageHost, options: PageStageOptions) {
    this.#host = host;
    this.#options = options;
    this.#slot = new KittySlot(options.terminal, () => host.changed());
    this.#pointer = new PagePointer(host);
  }

  /** A document has its zoom in its own toolbar. */
  get buttons(): readonly StageButton[] {
    const reload = { label: "Reload", run: () => this.reload() };
    if (this.#page?.reader) return [reload];
    return [{ label: "−", run: () => this.zoom(-1) }, { label: "+", run: () => this.zoom(1) }, reload];
  }

  render(area: Area): readonly string[] {
    const { left, ...page } = pageArea(area);
    const fit = fitOf(page, this.#zoom);
    if (JSON.stringify(fit) !== JSON.stringify(this.#fit)) {
      this.#fit = fit;
      this.#queue(() => this.#place());
    }
    if (this.#message !== undefined) return messageRows(this.#host, area, this.#message);
    if (this.#page?.closed) {
      const message = this.#busy ? "Opening…" : "The page stopped. Reload opens it again.";
      return messageRows(this.#host, area, message);
    }
    const key = `${area.columns}x${area.rows}`;
    if (this.#cells?.key !== key) {
      const indent = " ".repeat(left);
      this.#cells = { key, rows: this.#slot.cells(page.columns, page.rows).map((row) => indent + row) };
    }
    return this.#withCaret(this.#cells.rows, fit);
  }

  status(): string {
    const page = this.#page;
    const { width, height } = this.#fit ?? { width: 0, height: 0 };
    const zoomed = this.#zoom === 1 ? "" : ` at ${Math.round(this.#zoom * 100)}%`;
    const what = page?.reader ? displayPath(this.#options.path) : `${width}×${height}${zoomed}`;
    const problems = page?.problems.length ?? 0;
    return problems ? `${what} · ${plural(problems, "problem")} in the page` : what;
  }

  hint(): string {
    return this.question === undefined ? "" : "Enter yes · Esc no";
  }

  get question(): StageQuestion | undefined {
    const page = this.#page;
    const text = page?.question;
    if (!page || text === undefined) return undefined;
    return { text, answer: (accept) => void page.answer(accept).catch(() => undefined) };
  }

  reload(): void {
    this.#queue(async () => {
      const page = await this.#options.pages.page(this.#options.path, true);
      if (this.#disposed) return;
      await page.load();
      if (this.#disposed) return;
      await this.#place();
      this.#host.changed();
    });
  }

  /** Shows `page`, the file as it is now; settles once it is on screen or cannot be. */
  async refresh(page: FilePage): Promise<void> {
    // What is under way may be just that; a page that got stuck loading is not tried again while its file is the same.
    await Promise.all([this.#ready, this.#work]);
    if (page === this.#page && !(await page.stale())) return;
    this.#queue(() => this.#place());
    await this.#work;
  }

  key(data: string): boolean {
    const { question } = this;
    if (question) return this.#answerWith(data, question);
    const own = OWN_KEYS.find(({ keys }) => keys.some((key) => matchesKey(data, key)));
    if (own) {
      own.run(this);
      return true;
    }
    const typed = this.#whole(data);
    return typed === undefined || this.#type(typed);
  }

  mouse(event: TuiMouseEvent, area: Area): TuiMouseEventResult {
    const page = this.#page;
    const fit = this.#fit;
    const focus = event.type === "press" ? { ...QUIET, focus: true } : QUIET;
    if (!page || !fit || (page.question !== undefined && event.type !== "release")) return focus;
    const { columns, rows, left } = pageArea(area);
    const cell = { width: fit.width / columns, height: fit.height / rows };
    const pointer: Pointer = {
      x: (event.x - left + 0.5) * cell.width,
      y: (event.y + 0.5) * cell.height,
      modifiers: Number(event.alt) | (Number(event.ctrl) << 1) | (Number(event.shift) << 3),
    };
    switch (event.type) {
      case "press":
        if (event.button !== "left") return QUIET;
        this.#pointer.press(page.controls, event, pointer, cell);
        return { ...focus, capture: true };
      case "drag":
        this.#pointer.drag(page.controls, pointer);
        break;
      case "release":
        this.#pointer.release(page.controls, pointer);
        break;
      case "move":
        this.#pointer.hover(page.controls, pointer);
        break;
      case "wheel":
        this.#pointer.wheel(page.controls, event, pointer, cell);
        break;
      default:
    }
    return QUIET;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#placed();
    clearTimeout(this.#reload);
    this.#watcher?.close();
    this.#slot.dispose();
    this.#options.pages.use(this.#options.path, false);
    const page = this.#page;
    this.#page = undefined;
    void page?.hide().catch(() => undefined);
  }

  /** A document scales itself; a page is scaled as a whole. */
  zoom(steps: number): void {
    if (this.#page?.zoom(steps)) return;
    const at = ZOOMS.findIndex((zoom) => zoom >= this.#zoom);
    this.#zoom = steps ? (ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + steps))] ?? 1) : 1;
    this.#host.changed();
  }

  /** Marks the cell of the page's text cursor for Pi, so an input method opens its window beside the text it composes. */
  #withCaret(rows: readonly string[], fit: Fit): readonly string[] {
    const caret = this.#host.typing() ? this.#page?.caret : undefined;
    if (!caret) return rows;
    const row = Math.floor((caret.y / fit.height) * fit.rows);
    const column = Math.floor((caret.x / fit.width) * fit.columns);
    const line = rows[row];
    if (line === undefined || column < 0 || column >= fit.columns) return rows;
    return rows.with(row, markCell(line, column, CURSOR_MARKER));
  }

  #answerWith(data: string, { answer }: StageQuestion): true {
    // The Enter that pressed the page's button is still held down, or let go, when the question is there.
    if (isKeyRelease(data) || isKeyRepeat(data)) return true;
    const leaving = this.#page?.leaving;
    if (matchesKey(data, "enter") || data === "y") {
      if (leaving === undefined || performance.now() - leaving > READING_MS) answer(true);
      // Whoever types on has not seen that they are asked.
    } else if (matchesKey(data, "escape") || data === "n" || leaving !== undefined) answer(false);
    return true;
  }

  /** Text once all of a character is there; undefined for its first half. */
  #whole(data: string): string | undefined {
    const typed = this.#half && /^[\udc00-\udfff]$/.test(data) ? this.#half + data : data;
    this.#half = /^[\ud800-\udbff]$/.test(data) ? data : "";
    return this.#half ? undefined : typed;
  }

  #type(typed: string): boolean {
    const page = this.#page;
    const input = pageInput(KEYS, typed);
    if (!page || !input) return false;
    const send = (value: typeof input): void => void page.controls.input(value).catch(() => undefined);
    if (input.kind === "text") {
      send(input);
      return true;
    }
    if (input.key.toLowerCase() === "c" && (input.modifiers & 6) !== 0) {
      if (input.event === "down") void this.#copyOrLeave(page);
      return true;
    }
    send(input);
    // Terminals without the Kitty keyboard protocol never report that a key was let go.
    if (input.event === "down" && !this.#options.terminal.kittyProtocolActive) send({ ...input, event: "up" });
    return true;
  }

  /** Ctrl+C copies what is selected; with nothing selected it leaves the page, as it interrupts elsewhere. */
  async #copyOrLeave(page: FilePage): Promise<void> {
    const text = await page.controls.selection().catch(() => "");
    if (text) this.#host.copy(text);
    else this.#host.leave();
  }

  #queue(task: () => Promise<unknown>): void {
    this.#work = this.#work
      .then(async () => {
        if (this.#disposed) return;
        this.#busy = true;
        await task();
      })
      .catch((error) => {
        if (this.#disposed) return;
        this.#message = whyNot(error);
        this.#placed();
        this.#host.changed();
      })
      .finally(() => {
        this.#busy = false;
      });
  }

  /** Fills the stage with the file as it is now, in a new page if there is none or it stopped; says whether the file had changed. */
  async #place(): Promise<boolean> {
    const fit = this.#fit;
    if (!fit) return false;
    const { pages, path } = this.#options;
    pages.use(path, true);
    this.#watch();
    const page = await pages.page(path);
    const known = page === this.#page;
    if (this.#disposed) return false;
    if (!known) {
      this.#page = page;
      this.#message = "Opening…";
      this.#host.changed();
    }
    await page.resize(fit.width, fit.height);
    const loaded = await page.refresh();
    // The size may have changed again meanwhile; that change is queued behind this one.
    if (!this.#disposed) await page.show(fit, (png) => this.#frame(png));
    return loaded && known;
  }

  #frame(png: string): number {
    if (this.#disposed || !this.#fit || !this.#host.mounted()) return 0;
    const spent = this.#slot.frame(png, this.#fit.columns, this.#fit.rows);
    if (this.#message !== undefined) {
      this.#message = undefined;
      this.#host.changed();
    }
    this.#placed();
    return spent;
  }

  /** Follows edits of the file, also by editors that replace it. */
  #watch(): void {
    if (this.#watcher) return;
    const { path } = this.#options;
    try {
      this.#watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
        if (name !== null && name !== basename(path)) return;
        clearTimeout(this.#reload);
        this.#reload = setTimeout(() => {
          this.#queue(async () => {
            if (await this.#place()) this.#host.notice("Updated");
          });
        }, RELOAD_MS).unref();
      });
      this.#watcher.on("error", () => undefined);
    } catch {
      // Without a watcher, Reload still works.
    }
  }
}

const OWN_KEYS: readonly { readonly keys: readonly KeyId[]; run(stage: PageStage): void }[] = [
  { keys: ["ctrl+r"], run: (stage) => stage.reload() },
  { keys: ["ctrl+=", "ctrl++"], run: (stage) => stage.zoom(1) },
  { keys: ["ctrl+-"], run: (stage) => stage.zoom(-1) },
  { keys: ["ctrl+0"], run: (stage) => stage.zoom(0) },
];
