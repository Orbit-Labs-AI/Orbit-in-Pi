import { createHash } from "node:crypto";
import * as tui from "@earendil-works/pi-tui";
import type { PageBrowser } from "../browser/pages.ts";
import { displayPath } from "../files/names.ts";
import type { PhotoSource } from "../pictures/photo.ts";
import { VisualCache } from "../pictures/visual-cache.ts";
import { createVisualPainter } from "../pictures/visual-painter.ts";
import type { VisualRequest, VisualSource } from "../pictures/visual-types.ts";
import type { WaitingReply } from "../replies/reply.ts";
import type { ViewHost } from "./display.ts";
import type { MediaItem, PageItem } from "./media.ts";
import type { PictureInfo } from "./picture-selection.ts";
import { RenderedVisual } from "./rendered-visual.ts";
import { LinkStage } from "./stage-link.ts";
import { PageStage } from "./stage-page.ts";
import { StillStage } from "./stage-still.ts";
import { MessageStage, type Stage, type StageHost } from "./stage.ts";
import { TerminalPicture } from "./terminal-picture.ts";

export class Stages {
  readonly #scope: ViewHost;
  waiting: readonly WaitingReply[] = [];
  readonly #browser: (item: PageItem) => PageBrowser;
  /** Draws diagrams, and pictures where the terminal cannot scale them. It holds a browser, so it goes with the viewer. */
  #cache: VisualCache | undefined;
  /** The drawings on show, which look again when work of the cache is done. */
  readonly #drawings = new Set<RenderedVisual>();

  constructor(scope: ViewHost, browser: (item: PageItem) => PageBrowser) {
    this.#scope = scope;
    this.#browser = browser;
  }

  make(item: MediaItem, host: StageHost): Stage {
    switch (item.kind) {
      case "page":
        return this.#page(item, host);
      case "picture":
        return this.#picture(item, host, item);
      case "diagram":
        return this.#rendered({ kind: "mermaid", source: item.source }, "Mermaid", host, this.#info(item, item.source));
      case "link": {
        const show = (data: Buffer, mimeType: string) => this.#picture({ data, mimeType }, host, item);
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
    const screen = surface.screen;
    if (!screen?.terminal || !surface.showsPages) {
      const message = "This terminal cannot show pages or documents.\nOpen shows it outside Pi.";
      return new MessageStage(host, message, { status: displayPath(path) });
    }
    const { settings } = this.#scope;
    const keys = { reply: settings.get("keys.reply"), aside: settings.get("keys.aside") };
    const pages = this.#browser(item);
    return new PageStage(host, { path, terminal: screen.terminal, feedback: screen, pages, keys });
  }

  #info({ key, title }: Pick<MediaItem, "key" | "title">, source: string | Buffer, path?: string): PictureInfo {
    let id: string | undefined;
    return {
      title,
      path,
      item: key.length <= 160 ? key : "",
      identity: () => (id ??= createHash("sha256").update(source).digest("base64url")),
      waiting: () => this.waiting,
      key: (action) => this.#scope.settings.get(`keys.${action}`),
    };
  }

  #picture(
    picture: PhotoSource & { path?: string; detail?: string },
    host: StageHost,
    item: Pick<MediaItem, "key" | "title">,
  ): Stage {
    const { data, mimeType, path, detail } = picture;
    const info = this.#info(item, data === undefined ? picture.stamp : data, path);
    const { screen, fullscreen, protocol } = this.#scope.surface;
    const describe = (size: string): string =>
      detail ?? [size, path ? displayPath(path) : ""].filter(Boolean).join(" · ");
    if (screen && protocol === "kitty" && (fullscreen || this.#scope.pane))
      return new StillStage(host, new TerminalPicture(host, screen, picture, describe, !fullscreen), info);
    if (data === undefined)
      return new LinkStage(host, picture, (bytes, mime) =>
        this.#picture({ ...picture, data: bytes, mimeType: mime }, host, item),
      );
    const base64 = typeof data === "string" ? data : data.toString("base64");
    return this.#rendered({ kind: "image", source: `data:${mimeType};base64,${base64}` }, describe(""), host, info);
  }

  #rendered(source: VisualSource, label: string, host: StageHost, info: PictureInfo): Stage {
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
    return new StillStage(host, visual, info);
  }
}
