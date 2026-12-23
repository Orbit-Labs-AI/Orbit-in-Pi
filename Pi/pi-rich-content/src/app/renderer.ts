import {
  CustomEditor,
  getMarkdownTheme,
  VERSION,
  type MarkdownTransformContext,
} from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import { command, IDENTITY } from "../identity.ts";
import { createDraftPreview } from "../input/draft.ts";
import { installRichInput } from "../input/editor.ts";
import { formatKey } from "../kit/keys.ts";
import { installAdapter } from "../markdown/adapter.ts";
import { fileLink } from "../markdown/links.ts";
import type { AdapterOptions } from "../markdown/render-frame.ts";
import { MathCache } from "../pictures/math-cache.ts";
import { ThumbnailCache } from "../pictures/thumbnail-cache.ts";
import type { VisualSource } from "../pictures/visual-types.ts";
import { createVisuals } from "../pictures/visuals.ts";
import { CellSize } from "../terminal/cell-size.ts";
import { PanelShade } from "./panel-shade.ts";
import { Repaint, type RepaintScope } from "./repaint.ts";

const INPUT_NOTICE =
  "Rich input is unavailable because the native editor API is incompatible or already customized. Source editing is retained; the draft dock remains available.";
/** An input block without a renderer keeps its source. */
const NOTHING = { lines: [], provisional: false };

/** Everything that draws rich content in one session: answers, prompts, the draft and the editor. */
export class Renderer {
  readonly #scope: SessionScope;
  readonly #openVisual: (visual: VisualSource) => void;
  readonly #repaint = new Repaint((scope) => this.#paint(scope));
  readonly #adapter: ReturnType<typeof installAdapter>;
  readonly #input: ReturnType<typeof installRichInput>;
  readonly #visuals: ReturnType<typeof createVisuals>;
  readonly #thumbnails: ThumbnailCache;
  readonly #math = new MathCache(() => this.#repaint.request("waiting"));
  readonly #draftMath = new MathCache(() => this.#repaint.request("draft"));
  readonly #cellSize = new CellSize(tui);
  readonly #shade = new PanelShade();
  #draft: ReturnType<typeof createDraftPreview> | undefined;
  #hinted = false;

  constructor(scope: SessionScope, openVisual: (visual: VisualSource) => void) {
    this.#scope = scope;
    this.#openVisual = openVisual;
    const { ctx, settings, surface } = scope;
    const zoomKey = settings.get("keys.viewer");
    this.#thumbnails = new ThumbnailCache({
      cwd: ctx.cwd,
      onChange: () => this.#repaint.request("waiting"),
      dimensions: (data, mime) => tui.getImageDimensions(data, mime) ?? undefined,
    });
    this.#visuals = createVisuals(tui, {
      cwd: ctx.cwd,
      enabled: () => this.enabled,
      images: () => surface.showImages,
      fullscreen: () => surface.fullscreen,
      placeholders: () => surface.placeholders,
      rows: () => surface.screen?.terminal?.rows ?? 40,
      theme: () => ctx.ui.theme.appearance,
      onChange: () => this.#repaint.request("waiting"),
      browser: () => scope.browser,
      zoomKey: () => (zoomKey ? formatKey(zoomKey) : ""),
      screen: () => surface.rows,
      gaveUp: () => this.refresh(),
    });
    try {
      this.#adapter = installAdapter(tui, VERSION, this.#adapterOptions());
    } catch (error) {
      this.#thumbnails.dispose();
      throw error;
    }
    this.#input = this.#installInput();
    if (!this.#input.ready) ctx.ui.notify(INPUT_NOTICE, "warning");
  }

  get enabled(): boolean {
    return this.#scope.enabled;
  }

  get inputReady(): boolean {
    return this.#input.ready && this.#nativeEditor;
  }

  get status() {
    return {
      math: this.#math.status(),
      thumbnails: this.#thumbnails.status(),
      images: this.#adapter.mathStatus(),
    };
  }

  transform(markdown: string, context: MarkdownTransformContext): string {
    return this.#adapter.transform(markdown, context);
  }

  /** Draws everything again: after a change of settings, theme or terminal. */
  refresh(): void {
    this.#repaint.request("all");
  }

  /** Gives back the pictures the terminal holds, such as when nothing may be drawn any more. */
  releaseVisuals(): void {
    this.#visuals.clear();
  }

  reset(): void {
    this.#math.clear();
    this.#draftMath.clear();
    this.#thumbnails.clear();
    this.#draft?.reset();
    this.#adapter.clearImages();
    this.releaseVisuals();
    this.refresh();
  }

  approveImages(): Promise<void> | undefined {
    return this.#draft?.approveImages();
  }

  measureCells(): void {
    this.#cellSize.ask();
  }

  /** The widget above the editor shows the dock, and brings the screen everything is drawn on. */
  attach(screen: tui.TUI): tui.Component {
    const { ctx, settings, surface } = this.#scope;
    const previous = surface.screen?.terminal;
    surface.screen = screen;
    this.#cellSize.follow(screen);
    if (screen.terminal && screen.terminal !== previous) {
      this.#visuals.detach();
      this.#adapter.attachTerminal(screen.terminal);
      this.#visuals.attach(screen.terminal);
    }
    void this.#draft?.dispose().catch(() => this.#scope.notifySoon("Draft renderer shutdown failed.", "warning"));
    this.#draft = createDraftPreview(tui, {
      ui: ctx.ui,
      host: screen,
      cwd: ctx.cwd,
      enabled: () =>
        this.enabled && (settings.get("input.dock") || (settings.get("input.mode") === "rich" && this.inputReady)),
      dock: () => settings.get("input.dock"),
      showImages: () => surface.showImages,
      protocol: () => surface.protocol,
      markdownTheme: getMarkdownTheme,
      useDraft: (component) => this.#adapter.useDraft(component),
      useInput: (component) => this.#adapter.useInput(component),
      renderImage: (source, width, rows, scope) =>
        this.#visuals.render({ kind: "image", source }, width, { scope, authorized: true, maxRows: rows }),
      clearMath: () => this.#adapter.clearDraft(),
      clearVisuals: () => {
        this.#visuals.clearDraftData();
        this.#input.invalidate();
      },
      approveKey: () => {
        const key = settings.get("keys.approve");
        return key ? formatKey(key) : "";
      },
      requestRender: () => this.#repaint.request("draft"),
    });
    return this.#draft;
  }

  async dispose(): Promise<void> {
    this.#repaint.cancel();
    this.#cellSize.dispose();
    const draft = this.#draft?.dispose();
    this.#input.dispose();
    this.#adapter.dispose();
    const results = await Promise.allSettled([
      draft,
      this.#thumbnails.dispose(),
      this.#visuals.dispose(),
      this.#math.dispose(),
      this.#draftMath.dispose(),
    ]);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  get #nativeEditor(): boolean {
    return this.#scope.ctx.ui.getEditorComponent?.() === undefined;
  }

  #paint(scope: RepaintScope): void {
    if (!this.#scope.live) return;
    const { screen } = this.#scope.surface;
    if (scope === "all") this.#adapter.invalidate();
    else if (scope === "waiting") this.#adapter.refreshWaiting();
    this.#draft?.invalidate();
    if (scope === "all") {
      this.#input.invalidate();
      screen?.invalidate();
    } else this.#input.refresh();
    screen?.requestRender();
  }

  #adapterOptions(): AdapterOptions {
    const { ctx, settings, surface } = this.#scope;
    return {
      enabled: () => settings.get("general.enabled"),
      images: () => surface.mathImages,
      placeholders: () => surface.placeholders,
      surface: () => surface.mode ?? "unknown",
      screen: () => surface.rows,
      gaveUp: () => this.refresh(),
      environmentChanged: () => {
        this.#math.readmit();
        this.#draftMath.readmit();
      },
      visible: (component) => surface.visible(component),
      math: (request, visible) => this.#math.get(request, visible),
      draftMath: (request) => this.#draftMath.get(request),
      diagrams: (streaming) => surface.diagrams(streaming),
      visual: (source, width, scope, pending, visible) =>
        this.#visuals.render(source, width, { scope, pending, visible }),
      clearVisual: (scope) => this.#visuals.clearScope(scope),
      openVisual: (color) => {
        const visual = this.#visuals.shownAs(color);
        if (visual) this.#openVisual(visual);
        return visual !== undefined;
      },
      thumbnail: (href, columns, aspect, visible) =>
        settings.get("render.images") && surface.showImages
          ? this.#thumbnails.get(href, columns, aspect, visible)
          : undefined,
      layout: () => settings.get("render.layout"),
      cjkBold: () => settings.get("render.cjkBold"),
      html: () => settings.get("render.html"),
      frames: () => settings.get("render.frames"),
      answerImages: () => settings.get("render.images"),
      fileLinks: () => settings.get("render.fileLinks"),
      hint: () => this.#hint(),
      foreground: ({ messageType }) =>
        tui.colorToHex(ctx.ui.theme.colors[messageType === "user" ? "userMessageText" : "text"]),
      resolveLink: (href) => fileLink(href, ctx.cwd),
      background: (text) => this.#shade.paint(ctx.ui.theme, text),
      warn: () =>
        this.#scope.notifySoon(
          `${IDENTITY.product} fell back to native rendering for incompatible content.`,
          "warning",
        ),
    };
  }

  /** Rich input draws the editor through the draft preview; an incompatible native editor keeps source editing. */
  #installInput(): ReturnType<typeof installRichInput> {
    const { settings } = this.#scope;
    return installRichInput(CustomEditor, tui, VERSION, {
      enabled: () => this.enabled && settings.get("input.mode") === "rich",
      assist: () => settings.get("input.assist"),
      nativeEditor: () => this.#nativeEditor,
      epoch: () => this.#adapter.epoch(),
      changed: () => this.#draft?.sync(),
      render: (text, width) => this.#adapter.renderInput(() => this.#draft?.renderInput(text, width) ?? NOTHING),
      retain: (rows) => {
        this.#adapter.retainInput(rows);
        this.#visuals.retain("input", rows);
      },
      clear: () => this.#adapter.clearInput(),
      invalidate: () => this.#draft?.invalidate(),
    });
  }

  #hint(): void {
    if (this.#hinted || process.env.TERM_PROGRAM !== "Apple_Terminal") return;
    this.#hinted = true;
    this.#scope.notifySoon(
      `This terminal cannot show typeset LaTeX images. Run ${command("setup")} for the Ghostty/Kitty path; text math remains available meanwhile.`,
      "info",
    );
  }
}
