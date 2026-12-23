import { convertToPng } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import type { PageBrowser } from "../browser/pages.ts";
import { displayPath } from "../files/names.ts";
import type { SessionScope } from "../host/scope.ts";
import { VisualCache } from "../pictures/visual-cache.ts";
import { createVisualPainter } from "../pictures/visual-painter.ts";
import type { VisualRequest, VisualSource } from "../pictures/visual-types.ts";
import type { MediaItem, PageItem, PictureItem } from "./media.ts";
import { RenderedVisual } from "./rendered-visual.ts";
import { LinkStage } from "./stage-link.ts";
import { PageStage } from "./stage-page.ts";
import { StillStage } from "./stage-still.ts";
import { MessageStage, type Stage, type StageHost } from "./stage.ts";
import { TerminalPicture } from "./terminal-picture.ts";

export class Stages {
  readonly #scope: SessionScope;
  readonly #browser: (item: PageItem) => PageBrowser;
  /** Draws diagrams, and pictures where the terminal cannot scale them. It holds a browser, so it goes with the viewer. */
  #cache: VisualCache | undefined;
  /** The drawings on show, which look again when work of the cache is done. */
  readonly #drawings = new Set<RenderedVisual>();

  constructor(scope: SessionScope, browser: (item: PageItem) => PageBrowser) {
    this.#scope = scope;
    this.#browser = browser;
  }

  make(item: MediaItem, host: StageHost): Stage {
    switch (item.kind) {
      case "page":
        return this.#page(item, host);
      case "picture":
        return this.#picture(item, host);
      case "diagram":
        return this.#rendered({ kind: "mermaid", source: item.source }, "Mermaid", host);
      case "link": {
        const show = (data: string, mimeType: string) => this.#picture({ data, mimeType }, host);
        return new LinkStage(host, { href: item.href, cwd: this.#scope.ctx.cwd }, show);
      }
      case "card":
        return new MessageStage(host, item.detail, { status: displayPath(item.path) });
    }
  }

  /** Ends the diagram browser; the next drawing starts a new one. */
  async release(): Promise<void> {
    const cache = this.#cache;
    this.#cache = undefined;
    await cache?.dispose();
  }

  #page(item: PageItem, host: StageHost): Stage {
    const { path } = item;
    const { surface } = this.#scope;
    const terminal = surface.screen?.terminal;
    if (!terminal || !surface.showsPages) {
      const message = "This terminal cannot show pages or documents.\nOpen shows it outside Pi.";
      return new MessageStage(host, message, { status: displayPath(path) });
    }
    return new PageStage(host, { path, terminal, pages: this.#browser(item) });
  }

  /** In fullscreen mode the terminal crops and scales pictures itself; elsewhere Pi redraws rows in a way that would drop them. */
  #picture(picture: Pick<PictureItem, "data" | "mimeType" | "path" | "detail">, host: StageHost): Stage {
    const { data, mimeType, path, detail } = picture;
    const { screen, fullscreen, protocol } = this.#scope.surface;
    const describe = (size: string): string =>
      detail ?? [size, path ? displayPath(path) : ""].filter(Boolean).join(" · ");
    if (screen && fullscreen && protocol === "kitty") {
      const png =
        mimeType === "image/png" ? Promise.resolve(data) : convertToPng(data, mimeType).then((made) => made?.data);
      return new StillStage(host, new TerminalPicture(host, screen.terminal, png, describe));
    }
    return this.#rendered({ kind: "image", source: `data:${mimeType};base64,${data}` }, describe(""), host);
  }

  #rendered(source: VisualSource, label: string, host: StageHost): Stage {
    const { surface } = this.#scope;
    this.#cache ??= new VisualCache({
      onChange: () => this.#drawings.forEach((drawing) => drawing.refresh()),
      browser: () => this.#scope.browser,
    });
    const cache = this.#cache;
    const painter = createVisualPainter(tui, {
      enabled: () => this.#scope.enabled,
      images: () => surface.showImages,
      placeholders: () => surface.placeholders,
      transient: true,
    });
    if (surface.screen?.terminal) painter.attach(surface.screen.terminal);
    const backend = {
      painter,
      request: (request: VisualRequest) => cache.getLatest(request),
      disposed: () => this.#drawings.delete(visual),
    };
    const visual: RenderedVisual = new RenderedVisual(host, source, backend, label);
    this.#drawings.add(visual);
    return new StillStage(host, visual);
  }
}
