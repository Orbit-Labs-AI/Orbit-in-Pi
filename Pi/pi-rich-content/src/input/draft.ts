import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { Markdown, TUI } from "@earendil-works/pi-tui";
import { confirmChange } from "../kit/lifecycle/interaction.ts";
import { DraftImages } from "../pictures/draft-images.ts";
import { parseDraft, isPromptDraft, imageName } from "../pictures/references.ts";
import type { Drawing } from "./rows.ts";

type Tui = typeof import("@earendil-works/pi-tui");
interface DraftOptions {
  ui: ExtensionUIContext;
  host: TUI;
  cwd: string;
  enabled(): boolean;
  dock?(): boolean;
  showImages(): boolean;
  markdownTheme(): ConstructorParameters<Tui["Markdown"]>[3];
  useDraft(component: Markdown): void;
  useInput?(component: Markdown): void;
  /** An approved image, given as a data address, in so many rows and one that says how it is drawn. */
  renderImage(source: string, width: number, rows: number, scope: "draft" | "input"): string[];
  clearMath(): void;
  clearVisuals?(): void;
  approveKey?(): string;
  requestRender(): void;
}

function pendingHint(state: { state: string; problem?: string } | undefined, approveKey: string | undefined): string {
  if (state?.state === "blocked") return approveKey ? `${approveKey} to allow preview` : "preview needs approval";
  return state?.state === "unavailable" ? `no preview · ${state.problem}` : "loading preview…";
}

const dataUrl = ({ data, mime }: { data: string; mime: string }): string => `data:${mime};base64,${data}`;
const fit = (tui: Tui, text: string, width: number): string => tui.truncateToWidth(text, width, "…");

// The dock and editor are read-only views. Never write preview text back to the source.
class DraftPreview {
  readonly #tui: Tui;
  readonly #options: DraftOptions;
  readonly #images: DraftImages;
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
  }

  #imageCard(href: string, width: number, height: number): string[] {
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
    const rows = Math.min(6, height - 1);
    return [
      fit(this.#tui, theme.fg("muted", caption), width),
      ...(rows > 1 ? this.#options.renderImage(dataUrl(state), width, rows - 1, "draft") : []),
    ];
  }

  /** A formula or diagram of the input field, given as Markdown. */
  picture(markdown: string, width: number): Drawing {
    const tui = this.#tui;
    if (!this.#draws(width)) return { lines: [], provisional: false };
    const component = new tui.Markdown(markdown, 0, 0, this.#options.markdownTheme());
    this.#options.useInput?.(component);
    const lines = component.render(width);
    const end = lines.findLastIndex((line) => tui.stripTerminalSequences(line).trim());
    return { lines: lines.slice(0, end + 1), provisional: false };
  }

  /** What stands under the line of the input field that names an image; the line itself says its name. */
  image(href: string, width: number): Drawing {
    const { approveKey, showImages, ui } = this.#options;
    const drawing = (lines: readonly string[]): Drawing => ({ lines: [...lines], provisional: true });
    if (!this.#draws(width) || !showImages() || !this.#parsed.images.includes(href)) return drawing([]);
    const state = this.#images.get(href);
    if (state?.state !== "ready")
      return drawing([fit(this.#tui, ui.theme.fg("muted", pendingHint(state, approveKey?.())), width)]);
    return drawing(this.#options.renderImage(dataUrl(state), width, 3, "input"));
  }

  #draws(width: number): boolean {
    return !this.#disposed && this.#options.enabled() && this.#options.useInput !== undefined && width > 0;
  }

  async approveImages(): Promise<void> {
    const options = this.#options;
    if (this.#disposed || !options.enabled() || !options.showImages()) return;
    this.sync();
    await this.#images.approve(async (names, signal) => {
      const accepted = await confirmChange(
        { mode: "tui", ui: options.ui },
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

  /** The draft's tail above the image cards. Truncated output is explicitly labeled. */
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
      lines.push(...this.#imageCard(href, width, height - lines.length - 1));
    }
    return lines;
  }

  invalidate(): void {
    this.#markdown = undefined; // Rebuild with the active theme, not saved ANSI colors.
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#images.dispose();
    this.#options.clearMath();
    this.#options.clearVisuals?.();
    this.#source = "";
    this.#parsed = parseDraft("");
    this.#markdown = undefined;
  }
}

export function createDraftPreview(tui: Tui, options: DraftOptions): DraftPreview {
  return new DraftPreview(tui, options);
}
