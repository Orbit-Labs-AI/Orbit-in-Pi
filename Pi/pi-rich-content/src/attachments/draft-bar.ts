import {
  deleteKittyImage,
  getCapabilities,
  getCellDimensions,
  Image,
  truncateToWidth,
  visibleWidth,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import { command } from "../identity.ts";
import { chipText } from "../messages/chips.ts";
import { imageSize } from "../pictures/fit-picture.ts";
import { isImage, isReply, type Attachment, type ImageAttachment } from "./attachment.ts";
import type { ChipGroup } from "./chip-links.ts";
import { describeAttachment } from "./describe.ts";
import type { PngCache } from "./png-cache.ts";

const MAX_THUMBNAILS = 4;
const MAX_COLUMNS = 48;

interface DraftBarOptions {
  readonly scope: SessionScope;
  readonly pngs: PngCache;
  /** The attachments of the draft, and their labels as links. */
  draft(): { readonly items: readonly Attachment[]; readonly group: ChipGroup };
}

function thumbnailRows(count: number, screen: number): number {
  return count < 2
    ? Math.max(4, Math.min(10, Math.floor(screen * 0.25)))
    : Math.max(3, Math.min(6, Math.floor((screen * 0.3) / count)));
}

/** The attachments of the draft, above the input field: a line for each, and small pictures of the images. */
export class DraftBar implements Component {
  readonly #options: DraftBarOptions;
  readonly #thumbnails = new Map<number, { readonly key: string; readonly image: Image }>();
  /** The index of the attachment each row shows. */
  #rows: number[] = [];

  constructor(options: DraftBarOptions) {
    this.#options = options;
  }

  render(width: number): string[] {
    const { draft, scope } = this.#options;
    const shows = scope.enabled && width >= 4 && scope.settings.get("attachments.preview");
    const { items, group } = shows ? draft() : { items: [] as readonly Attachment[], group: undefined };
    const pictures = scope.surface.showImages && getCapabilities().images ? items.filter(isImage) : [];
    const shown = pictures.slice(0, MAX_THUMBNAILS);
    this.#release(shown);
    const rows = thumbnailRows(shown.length, scope.surface.screen?.terminal.rows ?? 40);
    const drawn = items.map((item, index) => [
      this.#line(item, group, width, index === 0),
      ...(isImage(item) && shown.includes(item) ? this.#picture(item, width, rows) : []),
    ]);
    this.#rows = drawn.flatMap((lines, index) => lines.map(() => index));
    return drawn.flat();
  }

  invalidate(): void {
    for (const { image } of this.#thumbnails.values()) image.invalidate();
  }

  /** The whole line and the picture open what they show, not only the label. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const index = event.type === "click" && event.button === "left" ? this.#rows[event.y] : undefined;
    if (index === undefined) return undefined;
    this.#options.draft().group.open(index);
    return { handled: true };
  }

  forget(item: ImageAttachment): void {
    const known = this.#thumbnails.get(item.id);
    if (known) this.#delete(item.id, known.image);
  }

  dispose(): void {
    this.#release([]);
  }

  /** `[PDF #2] report.pdf · 1.2 MB`; the first line also says how to open one. */
  #line(item: Attachment, group: ChipGroup | undefined, width: number, first: boolean): string {
    const { theme } = this.#options.scope.ctx.ui;
    const label = chipText(item);
    const linked = group?.link(theme.fg("accent", label), label) ?? label;
    const line = ` ${linked} ${theme.fg("muted", describeAttachment(item))}`;
    const hint = first ? this.#hint(item) : "";
    const whole = hint ? line + theme.fg("dim", `  · ${hint}`) : line;
    // The rest of a passage says more than the hint.
    return truncateToWidth(isReply(item) && visibleWidth(whole) > width ? line : whole, width, "…");
  }

  #hint(item: Attachment): string {
    const { scope } = this.#options;
    const { surface } = scope;
    if (isReply(item)) return surface.fullscreen ? "click to view" : "";
    const key = scope.shortcut("keys.attachments") || command("attachments");
    const outside = process.platform === "darwin" ? "⌘-click" : "Ctrl+click";
    const ways = [
      surface.fullscreen ? "click to view" : `${key} to view`,
      ...(getCapabilities().hyperlinks ? [`${outside} opens the app`] : []),
    ];
    return ways.join(", ");
  }

  #picture(item: ImageAttachment, width: number, rows: number): string[] {
    const { pngs, scope } = this.#options;
    const { theme } = scope.ctx.ui;
    const protocol = getCapabilities().images;
    const kitty = protocol === "kitty";
    const data = kitty ? pngs.get(item.base64, item.mimeType, () => scope.requestRender()) : item.base64;
    if (!data) return [truncateToWidth(`   ${theme.fg("dim", "Preparing preview…")}`, width, "…")];
    const cell = getCellDimensions();
    const columns = Math.max(12, Math.min(width - 4, MAX_COLUMNS));
    const key = [data.length, data.slice(-32), columns, rows, cell.widthPx, cell.heightPx, protocol].join(":");
    let known = this.#thumbnails.get(item.id);
    if (known?.key !== key) {
      if (known) this.#delete(item.id, known.image);
      const look = { fallbackColor: (text: string) => theme.fg("dim", text) };
      const size = { maxWidthCells: columns, maxHeightCells: rows, filename: item.name };
      known = {
        key,
        image: new Image(
          data,
          kitty ? "image/png" : item.mimeType,
          look,
          size,
          kitty ? imageSize(data, "image/png") : item.dimensions,
        ),
      };
      this.#thumbnails.set(item.id, known);
    }
    return [...known.image.render(width)];
  }

  /** Gives back what the terminal holds of pictures that are not shown any more. */
  #release(shown: readonly ImageAttachment[]): void {
    for (const [id, { image }] of this.#thumbnails) if (!shown.some((item) => item.id === id)) this.#delete(id, image);
  }

  #delete(id: number, image: Image): void {
    this.#thumbnails.delete(id);
    const held = image.getImageId();
    if (held !== undefined) this.#options.scope.surface.screen?.terminal?.write(deleteKittyImage(held));
  }
}
