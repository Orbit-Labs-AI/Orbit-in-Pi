import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { Markdown, TUI } from "@earendil-works/pi-tui";
import { Lexer } from "marked";
import { DraftImages } from "../pictures/draft-images.ts";
import { parseDraft, isPromptDraft, imageName } from "../pictures/references.ts";
import { ThumbnailCache } from "../pictures/thumbnail-cache.ts";
import { terminalThumbnail } from "../pictures/thumbnails.ts";

export { parseDraft };

type Tui = typeof import("@earendil-works/pi-tui");
interface DraftOptions {
  ui: Pick<ExtensionUIContext, "getEditorText" | "confirm" | "theme">;
  host: TUI;
  cwd: string;
  enabled(): boolean;

  dock?(): boolean;
  showImages(): boolean;
  protocol(): ReturnType<Tui["getCapabilities"]>["images"];
  markdownTheme(): ConstructorParameters<Tui["Markdown"]>[3];
  useDraft(component: Markdown): void;
  useInput?(component: Markdown): void;
  renderImage?(source: string, width: number, rows: number, scope: "draft" | "input"): string[];
  clearMath(): void;

  clearVisuals?(): void;

  approveKey?(): string;
  requestRender(): void;
}

function pendingHint(state: { state: string; problem?: string } | undefined, approveKey: string | undefined): string {
  if (state?.state === "blocked") return approveKey ? `${approveKey} to allow preview` : "preview needs approval";
  return state?.state === "unavailable" ? `no preview · ${state.problem}` : "loading preview…";
}

interface ReadyImage {
  href: string;
  data: string;
  mime: string;
  dimensions: { widthPx: number; heightPx: number };
}

const fit = (tui: Tui, text: string, width: number): string => tui.truncateToWidth(text, width, "…");

function imageOnly(part: { markdown: string; images: string[] }): boolean {
  return (
    part.images.length > 0 &&
    Lexer.lex(part.markdown).every(
      (token) =>
        token.type === "space" ||
        token.type === "def" ||
        (token.type === "paragraph" &&
          token.raw
            .trim()
            .split("\n")
            .filter((line) => line.trim())
            .every((line) => /^\*\*Image · .*\*\*$/.test(line))),
    )
  );
}

interface InputRows {
  lines: string[];
  provisional: boolean;
}

// The dock and editor are read-only views. Never write preview text back to the source.
class DraftPreview {
  readonly #tui: Tui;
  readonly #options: DraftOptions;
  readonly #native = new Map<string, { image: InstanceType<Tui["Image"]>; key: string }>();
  readonly #images: DraftImages;
  readonly #thumbnails: ThumbnailCache;
  #disposed = false;
  #source = "";
  #parsed = parseDraft("");
  #imageSelection = "[]";
  #markdown: Markdown | undefined;

  constructor(tui: Tui, options: DraftOptions) {
    this.#tui = tui;
    this.#options = options;
    const repaint = (): void => {
      if (!this.#disposed) options.requestRender();
    };
    const dimensions = (data: string, mime: string) => tui.getImageDimensions(data, mime) ?? undefined;
    this.#images = new DraftImages({ cwd: options.cwd, onChange: repaint, dimensions });
    this.#thumbnails = new ThumbnailCache({ cwd: options.cwd, onChange: repaint, dimensions });
  }

  #removeNative(href: string): void {
    const image = this.#native.get(href)?.image;
    this.#native.delete(href);
    const id = image?.getImageId();
    if (id === undefined) return;
    try {
      this.#options.host.terminal.write(this.#tui.deleteKittyImage(id));
    } catch {
      /* Closing terminal. */
    }
  }

  /** Follow the draft's text: images it no longer names lose their data and their approval. */
  sync(): void {
    if (this.#disposed) return;
    const options = this.#options;
    const text = options.enabled() ? options.ui.getEditorText() : "";
    const next = isPromptDraft(text) ? text : "";
    if (next !== this.#source) {
      this.#source = next;
      this.#parsed = parseDraft(next);
      options.clearMath();
      if (!next) options.clearVisuals?.();
      this.#markdown?.setText(this.#parsed.markdown);
    }
    const selected = options.showImages() ? this.#parsed.images : [];
    const selection = JSON.stringify(selected);
    if (selection !== this.#imageSelection) {
      this.#imageSelection = selection;
      options.clearVisuals?.();
    }
    this.#images.update(selected);
    for (const href of this.#native.keys()) {
      if (!options.showImages() || options.dock?.() === false || !this.#parsed.images.includes(href))
        this.#removeNative(href);
    }
  }

  #imageCard(href: string, width: number, height: number, pixels: boolean): string[] {
    const theme = this.#options.ui.theme;
    const caption = `[Image · ${imageName(href)}]`;
    if (!this.#options.showImages() || !this.#parsed.images.includes(href))
      return [fit(this.#tui, theme.fg("muted", caption), width)];
    const state = this.#images.get(href);
    if (state?.state !== "ready") {
      return [
        fit(this.#tui, theme.fg("muted", `${caption} · ${pendingHint(state, this.#options.approveKey?.())}`), width),
      ];
    }
    const lines = [fit(this.#tui, theme.fg("muted", caption), width)];
    const remaining = Math.min(6, height - 1);
    if (remaining < 1) return lines;
    const image = { href, data: state.data, mime: state.mime, dimensions: state.dimensions };
    lines.push(...this.#imageBody(image, width, remaining, pixels));
    return lines;
  }

  #imageBody(image: ReadyImage, width: number, remaining: number, pixels: boolean): readonly string[] {
    const options = this.#options,
      tui = this.#tui;
    if (options.renderImage && remaining > 1) {
      return options.renderImage(
        `data:${image.mime};base64,${image.data}`,
        width,
        remaining - 1,
        pixels ? "draft" : "input",
      );
    }
    const cell = tui.getCellDimensions(),
      protocol = options.protocol();
    const safeWidth =
      protocol === "iterm2"
        ? Math.floor(
            (remaining * cell.heightPx * image.dimensions.widthPx) / (image.dimensions.heightPx * cell.widthPx),
          )
        : 48;
    // Native image reservation rows are safe only in the bounded dock. The
    // scrollable input uses ordinary ANSI cells so clipping cannot orphan pixels.
    if (pixels && safeWidth >= 1 && protocol) {
      return this.#nativeImage(image, width, remaining, Math.max(1, Math.min(48, width, safeWidth)));
    }
    return this.#thumbnail(image, width, remaining, (2 * cell.widthPx) / cell.heightPx);
  }

  #nativeImage(image: ReadyImage, width: number, remaining: number, maxWidth: number): readonly string[] {
    const tui = this.#tui,
      theme = this.#options.ui.theme;
    const key = `${remaining}:${maxWidth}:${image.mime}`;
    let cached = this.#native.get(image.href);
    if (cached?.key !== key) {
      this.#removeNative(image.href);
      cached = {
        key,
        image: new tui.Image(
          image.data,
          image.mime,
          { fallbackColor: (text) => this.#options.ui.theme.fg("dim", text) },
          { maxWidthCells: maxWidth, maxHeightCells: remaining, filename: imageName(image.href) },
          image.dimensions,
        ),
      };
      this.#native.set(image.href, cached);
    }
    try {
      const bitmap = cached.image.render(width);
      return bitmap.length <= remaining ? bitmap : [];
    } catch {
      return [fit(tui, theme.fg("dim", "Image preview unavailable"), width)];
    }
  }

  #thumbnail(image: ReadyImage, width: number, remaining: number, aspect: number): readonly string[] {
    const tui = this.#tui;
    const columns = Math.max(
      1,
      Math.min(
        32,
        width,
        Math.floor((2 * remaining * image.dimensions.widthPx) / (image.dimensions.heightPx * aspect)),
      ),
    );
    const thumb = this.#thumbnails.get(`data:${image.mime};base64,${image.data}`, columns, aspect);
    const bitmap = thumb ? terminalThumbnail(tui, thumb) : [];
    if (bitmap.length && bitmap.length <= remaining) return bitmap;
    return [
      fit(tui, this.#options.ui.theme.fg("dim", "Image ready · pixel preview needs a compatible terminal"), width),
    ];
  }

  #inputText(markdown: string, width: number): string[] {
    const tui = this.#tui;
    const component = new tui.Markdown(markdown, 0, 0, this.#options.markdownTheme());
    this.#options.useInput?.(component);
    const lines = [...component.render(width)];
    while (lines.length) {
      const tail = lines.at(-1);
      if (tail === undefined || tui.stripTerminalSequences(tail).trim()) break;
      lines.pop();
    }
    return lines;
  }

  renderInput(text: string, width: number): InputRows {
    const options = this.#options;
    if (this.#disposed || !options.enabled() || !options.useInput || width < 1)
      return { lines: [], provisional: false };
    const part = parseDraft(text);
    const lines = part.limited || imageOnly(part) ? [] : this.#inputText(part.markdown, width);
    for (const href of part.images) lines.push(...this.#imageCard(href, width, 5, false));
    return { lines, provisional: part.images.length > 0 };
  }

  async approveImages(): Promise<void> {
    const options = this.#options;
    if (this.#disposed || !options.enabled() || !options.showImages()) return;
    this.sync();
    await this.#images.approve(async (names, signal) => {
      const accepted = await options.ui.confirm(
        "Allow local draft image previews?",
        names.join("\n") +
          "\n\nRead only these exact files for this draft. Nothing is uploaded or added to the model request by this preview. Removing the reference revokes permission.",
        { signal },
      );
      // An open dialog does not necessarily redraw the editor. Recheck now.
      this.sync();
      return accepted && !this.#disposed;
    });
  }

  /** The draft's tail above the image cards. Truncated output is explicitly labeled. Draft math
   * uses ordinary Kitty cells or text, never native image reservation rows. */
  #dockText(width: number, height: number): readonly string[] {
    const options = this.#options;
    if (!this.#markdown) {
      this.#markdown = new this.#tui.Markdown(this.#parsed.markdown, 0, 0, options.markdownTheme());
      options.useDraft(this.#markdown);
    }
    const body = this.#markdown.render(width);
    const imageRows = options.showImages() && this.#parsed.images.length ? Math.min(height - 3, 7) : 0;
    const textRows = Math.max(1, height - 1 - imageRows);
    if (body.length <= textRows) return body;
    if (textRows <= 1) return body.slice(-1);
    return [
      fit(this.#tui, options.ui.theme.fg("dim", "… earlier draft content"), width),
      ...body.slice(-(textRows - 1)),
    ];
  }

  render(width: number): string[] {
    if (this.#disposed || width < 1) return [];
    this.sync();
    const options = this.#options,
      theme = options.ui.theme;
    if (!this.#source.trim() || options.dock?.() === false) return [];
    const rows = options.host.terminal?.rows ?? 40;
    const height = Math.max(1, Math.min(18, Math.floor(rows * 0.35)));
    if (this.#parsed.limited)
      return [fit(this.#tui, theme.fg("muted", "Live preview paused · draft exceeds 16,384 characters"), width)];
    if (height < 3) return [fit(this.#tui, theme.fg("muted", "Live draft · source below"), width)];
    const lines = [
      fit(this.#tui, theme.fg("accent", "Live draft · source below"), width),
      ...this.#dockText(width, height),
    ];
    if (!options.showImages()) return lines;
    for (const href of this.#parsed.images) {
      if (lines.length >= height - 1) break;
      lines.push(...this.#imageCard(href, width, height - lines.length - 1, true));
    }
    return lines;
  }

  invalidate(): void {
    this.#markdown = undefined; // Rebuild with the active theme, not saved ANSI colors.
    for (const entry of this.#native.values()) entry.image.invalidate();
  }

  reset() {
    this.#thumbnails.clear();
  }

  dispose(): Promise<void> {
    if (this.#disposed) return this.#thumbnails.dispose();
    this.#disposed = true;
    for (const href of this.#native.keys()) this.#removeNative(href);
    this.#images.dispose();
    this.#options.clearMath();
    this.#options.clearVisuals?.();
    this.#source = "";
    this.#parsed = parseDraft("");
    this.#markdown = undefined;
    return this.#thumbnails.dispose();
  }
}

export function createDraftPreview(tui: Tui, options: DraftOptions): DraftPreview {
  return new DraftPreview(tui, options);
}
