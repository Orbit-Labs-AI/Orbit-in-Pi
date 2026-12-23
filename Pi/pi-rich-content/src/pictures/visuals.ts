import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { codeFence } from "../files/code-fence.ts";
import { ImageLayers, type ImageScope } from "../terminal/image-layers.ts";
import { imageIdAt } from "../terminal/kitty.ts";
import { insideDirectory, PictureProblem, readLocalFile } from "./assets.ts";
import { DRAFT_READ_MS, DraftImages } from "./draft-images.ts";
import { PICTURE_BYTES, pictureUrl } from "./fit-picture.ts";
import { imageName, parseDraft } from "./references.ts";
import { VisualCache } from "./visual-cache.ts";
import { Drawings } from "./visual-drawings.ts";
import { visualViewport } from "./visual-geometry.mjs";
import { createVisualPainter, type VisualPainter, type VisualPaintMode } from "./visual-painter.ts";
import type { VisualSource } from "./visual-types.ts";

type Tui = typeof import("@earendil-works/pi-tui");
interface VisualItem extends VisualSource {
  title: string;
}

function closedMermaidFence(token: { lang?: string; raw: string }): boolean {
  if (token.lang?.trim().split(/\s+/)[0]?.toLowerCase() !== "mermaid") return false;
  return codeFence(token.raw) === "closed";
}

export function collectVisuals(tui: Tui, source: string): VisualItem[] {
  if (Buffer.byteLength(source, "utf8") > 256_000) return [];
  const result: VisualItem[] = [];
  const images = new Set<string>();
  const image = (href: string, title?: string) => {
    if (result.length >= 64 || images.has(href)) return;
    images.add(href);
    result.push({ kind: "image", source: href, title: `Image · ${title || imageName(href)}` });
  };
  try {
    const parser = new tui.Marked();
    parser.walkTokens(parser.lexer(source), (token) => {
      if (result.length >= 64) return;
      if (token.type === "image") image(token.href, token.text);
      if (token.type === "code" && closedMermaidFence(token))
        result.push({ kind: "mermaid", source: token.text, title: `Mermaid · ${result.length + 1}` });
    });
    for (const href of parseDraft(source).images) image(href);
    return result;
  } catch {
    return [];
  } // Never surface a parser diagnostic containing draft text.
}

function unreadable(href: string): string | undefined {
  if (/^https?:/i.test(href)) return "it is on the web and is not loaded here";
  if (/^[\\/]{2}/.test(href)) return "it is on another machine";
  return !href || href.length > 256_000 ? "its address is empty or too long" : undefined;
}

interface VisualsOptions {
  cwd: string;
  enabled(): boolean;
  images(): boolean;
  fullscreen(): boolean;
  placeholders(): boolean;
  rows(): number;
  theme(): "dark" | "light";
  onChange(): void;
  browser?(): string | undefined;

  zoomKey?(): string;
  /** The rows on screen in fullscreen mode, where the user sees no others; undefined elsewhere. */
  screen?(): readonly string[] | undefined;

  gaveUp?(): void;
}
type Viewport = ReturnType<typeof visualViewport>;

/** Rows a visual may use: the input and dock leave room for the editor, the transcript up to 60% of the screen. */
function availableRows(scope: ImageScope, rows: number): number {
  if (scope === "input") return Math.max(1, Math.floor(rows * 0.3) - 4);
  if (scope === "draft") return Math.max(1, Math.min(18, Math.floor(rows * 0.35)) - 4);
  return Math.max(1, Math.min(24, Math.floor(rows * 0.6)));
}

function cellSize(
  mode: VisualPaintMode,
  cell: { widthPx: number; heightPx: number },
): { width: number; height: number } {
  if (mode === "ansi") return { width: 1, height: 2 };
  return {
    width: Number.isFinite(cell.widthPx) && cell.widthPx >= 1 ? cell.widthPx : 8,
    height: Number.isFinite(cell.heightPx) && cell.heightPx >= 1 ? cell.heightPx : 16,
  };
}

/** How a visual is drawn: `authorized` accepts raw image data from a draft loader, `maxRows` caps its height and
 * `pending` runs while it is still loading. */
interface VisualRender {
  scope: ImageScope;
  authorized?: boolean;
  maxRows?: number;
  pending?: () => void;
  visible?: () => boolean;
}

class Visuals {
  readonly cache: VisualCache;
  /** Never let an authorized draft image survive in the transcript's cache. */
  readonly draftCache: VisualCache;
  readonly #tui: Tui;
  readonly #options: VisualsOptions;
  readonly #listeners = new Set<() => void>();
  readonly #painters: ImageLayers<VisualPainter>;
  readonly #answers: Drawings;
  readonly #drafts: Drawings;
  #disposed = false;
  #geometry = "";
  #terminalSize = "";
  /** What each picture in the transcript shows, by the ID of its placeholder cells. */
  readonly #shown = new Map<number, VisualSource>();

  constructor(tui: Tui, options: VisualsOptions) {
    this.#tui = tui;
    this.#options = options;
    const changed = (): void => this.#changed();
    this.cache = new VisualCache({ onChange: changed, browser: options.browser });
    this.draftCache = new VisualCache({ onChange: changed, browser: options.browser });
    const load = (href: string, signal: AbortSignal) => this.#load(href, signal);
    this.#answers = new Drawings(this.cache, load);
    this.#drafts = new Drawings(this.draftCache, load);
    this.#painters = new ImageLayers(() => this.#painter());
  }

  #painter(): VisualPainter {
    const options = this.#options;
    return createVisualPainter(this.#tui, {
      enabled: () => !this.#disposed && options.enabled(),
      images: options.images,
      placeholders: options.placeholders,
      screen: options.screen,
      gaveUp: options.gaveUp,
      forget: (id) => this.#shown.delete(id),
    });
  }

  #changed(): void {
    if (this.#disposed) return;
    try {
      this.#options.onChange();
    } catch {
      /* A closing UI must not break reader cleanup. */
    }
    for (const callback of this.#listeners) {
      try {
        callback();
      } catch {
        /* Independent subscribers. */
      }
    }
  }

  async #load(href: string, signal: AbortSignal): Promise<string> {
    const embedded = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(href);
    return pictureUrl(
      embedded?.[1]
        ? Buffer.from(embedded[1], "base64")
        : await readLocalFile(href, this.#options.cwd, PICTURE_BYTES, signal),
    );
  }

  /** When a file inside the working directory was written, so that a picture made again is drawn again. */
  #version(href: string): string {
    if (href.startsWith("data:")) return "";
    try {
      const path = resolve(this.#options.cwd, decodeURIComponent(href));
      if (!insideDirectory(this.#options.cwd, path)) return "";
      const { mtimeMs, size } = statSync(path);
      return `${mtimeMs}:${size}`;
    } catch {
      return "";
    }
  }

  #zoomHint(): string {
    const key = this.#options.zoomKey?.() ?? "";
    return `${key || "/rich view"} to zoom`;
  }

  subscribe(callback: () => void): () => void {
    this.#listeners.add(callback);
    return () => {
      this.#listeners.delete(callback);
    };
  }

  attach(next: { write(text: string): void }): void {
    this.#painters.attach(next);
  }

  detach(): void {
    this.#painters.detach();
  }

  clearScope(scope: ImageScope): void {
    this.#painters[scope].clear();
  }

  shownAs(id: number): VisualSource | undefined {
    return this.#shown.get(id);
  }

  retain(scope: ImageScope, rows: readonly string[]): void {
    this.#painters[scope].retain(rows);
  }

  clearDraftData(): void {
    this.#drafts.clear();
    this.draftCache.clear();
    this.clearScope("input");
    this.clearScope("draft");
  }

  clear(): void {
    this.#answers.clear();
    this.#drafts.clear();
    this.cache.clear();
    this.draftCache.clear();
    this.#shown.clear();
    for (const painter of this.#painters.all) painter.clear();
    this.#changed();
  }

  /**
   * The pixel viewport within the available rows. A new cell size, protocol, screen or theme draws everything anew; with
   * only another terminal size, pictures that still fit stay.
   */
  #viewport(mode: VisualPaintMode, width: number, available: number, maxRows: number | undefined): Viewport {
    const tui = this.#tui,
      options = this.#options,
      cell = tui.getCellDimensions();
    const geometry = `${mode}:${cell.widthPx}:${cell.heightPx}:${tui.getCapabilities().images}:${options.fullscreen()}:${options.theme()}`;
    const terminal = `${process.stdout.columns}:${options.rows()}`;
    if (geometry !== this.#geometry) {
      this.#geometry = geometry;
      this.#answers.clear();
      this.#drafts.clear();
      this.#shown.clear();
      for (const target of this.#painters.all) target.clear();
    } else if (terminal !== this.#terminalSize) this.#painters.renew();
    this.#terminalSize = terminal;
    const size = cellSize(mode, cell);
    return visualViewport(
      Math.max(1, Math.min(width, mode === "ansi" ? 64 : 240)),
      Math.max(1, Math.min(maxRows ?? available, available, mode === "ansi" ? 20 : 100)),
      size.width,
      size.height,
    );
  }

  render(source: VisualSource, width: number, how: VisualRender): string[] {
    const tui = this.#tui,
      options = this.#options,
      { scope } = how,
      answer = scope === "transcript";
    const fit = (text: string) => tui.truncateToWidth(text, Math.max(1, width), "…");
    if (!options.enabled() || !options.images() || this.#disposed)
      return [fit("Images disabled · terminal.showImages")];
    const load = source.kind === "image" && !how.authorized,
      what = source.kind === "image" ? "Picture" : "Diagram";
    if (load && !answer) return [fit("Image reference · draft previews require the exact-file loader")];
    const never = load ? unreadable(source.source) : undefined;
    if (never) return [fit(`Picture not shown · ${never}`)];
    const painter = this.#painters[scope],
      drawings = answer ? this.#answers : this.#drafts,
      theme = options.theme();
    const viewport = this.#viewport(painter.mode(), width, availableRows(scope, options.rows()), how.maxRows);
    const group = createHash("sha256")
      .update(scope + ":" + source.kind + ":")
      .update(source.source)
      .digest("hex");
    const key = JSON.stringify([group, viewport, theme, load ? this.#version(source.source) : ""]);
    const request = { ...source, ...viewport, theme };
    const { bitmap, problem } = drawings.paint(key, request, painter, { load, group, visible: how.visible });
    if (problem) return [fit(`${what} not shown · ${problem}`)];
    if (!bitmap) {
      how.pending?.();
      return [fit(`${what} · drawing…`)];
    }
    const color = answer && bitmap[0] ? imageIdAt(bitmap[0]) : undefined;
    if (color !== undefined) this.#shown.set(color, { kind: source.kind, source: source.source });
    const label = painter.mode() === "ansi" ? "ANSI preview" : "Fit";
    const indent = " ".repeat(
      Math.max(0, Math.floor((width - Math.max(...bitmap.map((line) => tui.visibleWidth(line)))) / 2)),
    );
    return [...bitmap.map((line) => indent + line), fit(`${label} · ${this.#zoomHint()}`)];
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#answers.clear();
    this.#drafts.clear();
    this.#listeners.clear();
    this.#shown.clear();
    this.#painters.dispose();
    const cleanup = await Promise.allSettled([this.draftCache.dispose(), this.cache.dispose()]);
    if (cleanup.some((result) => result.status === "rejected"))
      throw new Error("Visual browser cleanup could not be verified.");
  }
}

export function createVisuals(tui: Tui, options: VisualsOptions): Visuals {
  return new Visuals(tui, options);
}

function waitForLoaderState(
  loader: DraftImages,
  href: string,
  signal: AbortSignal,
  setNotify: (cb: (() => void) | undefined) => void,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = () => {
      clearTimeout(timer);
      setNotify(undefined);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const check = () => {
      if (loader.get(href)?.state !== "loading" || signal.aborted) finish();
    };
    setNotify(check);
    timer = setTimeout(finish, DRAFT_READ_MS + 1000);
    signal.addEventListener("abort", finish, { once: true });
    check();
  });
}

interface PictureRequest {
  cwd: string;
  signal: AbortSignal;
  /** Asked before a file outside the working directory is read. */
  allow(names: string[], signal: AbortSignal): Promise<boolean>;
}

/**
 * The picture a Markdown reference names, as a data URL; undefined when the look at it ended or was not allowed, and a
 * PictureProblem when it cannot be shown. Remote addresses are never fetched, and permission is for this one file and
 * this one look at it, never for its folder.
 */
export async function loadPicture(tui: Tui, href: string, request: PictureRequest): Promise<string | undefined> {
  const { cwd, signal } = request;
  const never = unreadable(href);
  if (never) throw new PictureProblem(never);
  if (href.startsWith("data:")) return pictureUrl(Buffer.from(href.slice(href.indexOf(",") + 1), "base64"));
  let notify: (() => void) | undefined;
  const loader = new DraftImages({
    cwd,
    dimensions: (data, mime) => tui.getImageDimensions(data, mime) ?? undefined,
    onChange: () => notify?.(),
  });
  const setNotify = (cb: (() => void) | undefined) => {
    notify = cb;
  };
  try {
    loader.update([href]);
    await waitForLoaderState(loader, href, signal, setNotify);
    if (signal.aborted) return undefined;
    if (loader.get(href)?.state === "blocked") {
      await loader.approve((names, approval) => request.allow(names, AbortSignal.any([signal, approval])));
      await waitForLoaderState(loader, href, signal, setNotify);
    }
    const state = loader.get(href);
    if (signal.aborted || state?.state === "blocked") return undefined;
    if (state?.state !== "ready")
      throw new PictureProblem((state?.state === "unavailable" && state.problem) || "it took too long to read");
    return `data:${state.mime};base64,${state.data}`;
  } finally {
    loader.dispose();
  }
}
