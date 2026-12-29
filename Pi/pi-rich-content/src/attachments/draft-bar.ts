import {
  deleteKittyImage,
  getCapabilities,
  getCellDimensions,
  Image,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import { command } from "../identity.ts";
import { cellWidth, clip, excerpt, wrapWithin } from "../kit/layout/cells.ts";
import { Line, type Act } from "../kit/layout/line.ts";
import { pack } from "../kit/layout/pack.ts";
import { plainLine } from "../kit/text.ts";
import { chipText } from "../messages/chips.ts";
import { imageSize } from "../pictures/fit-picture.ts";
import { isImage, isReply, type Attachment, type ImageAttachment } from "./attachment.ts";
import type { ChipGroup } from "./chip-links.ts";
import { aboutReply, describeDraft } from "./describe.ts";
import type { PngCache } from "./png-cache.ts";

const MAX_THUMBNAILS = 4;
const MAX_COLUMNS = 48;
/** Without its pictures the bar takes a quarter of the screen at most, and never more rows than this. */
const MOST_ROWS = 8;
/** Of more attachments than that only the labels stand side by side, in so many rows. */
const LABEL_ROWS = 3;
/** With its pictures it takes no more than this share of the screen. */
const PICTURE_SHARE = 0.4;
/** A lower picture shows nothing. */
const MIN_PICTURE = 3;
/** A screen with fewer rows has none to spare for pictures. */
const LOW_SCREEN = 14;

interface DraftBarOptions {
  readonly scope: SessionScope;
  readonly pngs: PngCache;
  /** The number of the chip at the cursor. */
  atCursor(): number | undefined;
  /** The attachments of the draft, and their labels as links. */
  draft(): Draft;
}

interface Draft {
  readonly items: readonly Attachment[];
  readonly group: ChipGroup;
}

interface Drawing extends Draft {
  readonly width: number;
  readonly most: number;
  /** The number of the one that is shown in full. */
  readonly current: number | undefined;
}

/** A row and what a click on one of its columns does. The rows of a picture are not measured: they hold all its bytes. */
type Row = Pick<Line, "text" | "at">;

/** A picture for each of these, or for fewer where they would be too small. */
function thumbnailRows(count: number, height: number, lines: number): { shown: number; rows: number } {
  const left = height < LOW_SCREEN ? 0 : Math.floor(height * PICTURE_SHARE) - lines;
  for (let shown = Math.min(count, MAX_THUMBNAILS); shown > 0; shown--) {
    const wanted = shown === 1 ? Math.max(4, Math.min(10, Math.floor(height * 0.25))) : Math.min(6, height * 0.3);
    const rows = Math.floor(Math.min(wanted, left / shown));
    if (rows >= MIN_PICTURE) return { shown, rows };
  }
  return { shown: 0, rows: 0 };
}

/**
 * The attachments of the draft, above the input field: a line for each and small pictures of the images. Many of them
 * are only labels, with the one at the cursor in full, and a click on the rest opens a list of all.
 */
export class DraftBar implements Component {
  readonly #options: DraftBarOptions;
  readonly #thumbnails = new Map<number, { readonly key: string; readonly image: Image }>();
  #rows: readonly Row[] = [];

  constructor(options: DraftBarOptions) {
    this.#options = options;
  }

  render(width: number): string[] {
    const { atCursor, draft, scope } = this.#options;
    this.#rows = [];
    if (!scope.enabled || width < 4) {
      this.#release([]);
      return [];
    }
    const { items, group } = draft();
    if (!items.length && !this.#thumbnails.size) return [];
    const preview = scope.settings.get("attachments.preview");
    const listed = items.filter((item) => preview || isReply(item));
    const height = scope.surface.screen?.terminal.rows ?? 40;
    const most = Math.max(2, Math.min(MOST_ROWS, height >> 2));
    const replies = listed.filter(isReply);
    const current = atCursor() ?? (replies.length === 1 ? replies[0]?.id : undefined);
    const drawing = { items, group, width, most, current };
    if (listed.length > most) {
      this.#release([]);
      this.#rows = this.#labels(listed, drawing);
    } else {
      const images = preview && scope.surface.showImages && getCapabilities().images ? listed.filter(isImage) : [];
      this.#rows = this.#inFull(listed, images, height, drawing);
    }
    return this.#rows.map(({ text }) => text);
  }

  invalidate(): void {
    for (const { image } of this.#thumbnails.values()) image.invalidate();
  }

  /** The whole line and the picture open what they show, not only the label. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const act = event.type === "click" && event.button === "left" ? this.#rows[event.y]?.at(event.x) : undefined;
    if (!act) return undefined;
    act();
    return { handled: true };
  }

  forget(item: ImageAttachment): void {
    const known = this.#thumbnails.get(item.id);
    if (known) this.#delete(item.id, known.image);
  }

  dispose(): void {
    this.#release([]);
  }

  #inFull(listed: readonly Attachment[], images: readonly ImageAttachment[], height: number, drawing: Drawing): Row[] {
    const { current, most, width } = drawing;
    const budget = most - listed.length + 1;
    const lines = listed.map((item, index) =>
      this.#entry(item, drawing, item.id === current || listed.length === 1 ? budget : 1, index === 0),
    );
    const { rows, shown } = thumbnailRows(images.length, height, lines.flat().length);
    const pictures = images.slice(0, shown);
    this.#release(pictures);
    return listed.flatMap((item, index) => {
      const act = this.#opener(item, drawing);
      const drawn = isImage(item) && pictures.includes(item) ? this.#picture(item, width, rows) : [];
      return [...lines[index]!, ...drawn.map((text) => ({ text, at: () => act }))];
    });
  }

  #labels(listed: readonly Attachment[], drawing: Drawing): Row[] {
    const { current, group, most, width } = drawing;
    const { theme } = this.#options.scope.ctx.ui;
    const at = listed.find(({ id }) => id === current);
    const full = at ? this.#entry(at, drawing, Math.max(1, most - LABEL_ROWS), false) : [];
    const more = (count: number): string => `+${count} more`;
    const { rows, hidden } = pack(
      listed.flatMap((item) => (item === at ? [] : [{ item, label: chipText(item), rank: 0 }])),
      width - 1,
      {
        width: ({ label }) => cellWidth(label),
        more: (count) => cellWidth(more(count)),
        gap: 2,
        rows: Math.min(LABEL_ROWS, most - full.length),
      },
    );
    const lines = rows.map((items) => {
      const line = new Line();
      for (const { item, label } of items) {
        line.add(line.width ? "  " : " ");
        line.add(group.link(theme.fg("accent", label), label), this.#opener(item, drawing));
      }
      return line;
    });
    const last = lines.at(-1);
    if (hidden.length && last) {
      last.add("  ").add(theme.fg("accent", more(hidden.length)), () => this.#openList());
      const hint = `  ${this.#way("for all")}`;
      if (last.width + cellWidth(hint) < width) last.add(theme.fg("dim", hint));
    }
    return [...full, ...lines];
  }

  #opener({ id }: Attachment, { group, items }: Drawing): Act {
    return () => group.open(items.findIndex((item) => item.id === id));
  }

  /** A label with what it stands for, in so many rows at most. The list and the viewer have what is cut. */
  #entry(item: Attachment, drawing: Drawing, budget: number, isFirst: boolean): Line[] {
    const { group, width } = drawing;
    const { theme } = this.#options.scope.ctx.ui;
    const label = chipText(item);
    const act = this.#opener(item, drawing);
    const indent = cellWidth(label) + 2;
    const room = Math.max(1, width - indent - 1);
    const about = isReply(item) && item.comment ? aboutReply(item) : "";
    // A comment can be as long as a file.
    const said = plainLine(excerpt(describeDraft(item), budget * width));
    const color = about ? "text" : "muted";
    const rows = wrapWithin(said, room, budget);
    const lines = rows.map((row, index) => {
      const start = index ? " ".repeat(indent) : ` ${group.link(theme.fg("accent", label), label)} `;
      return new Line(clip(start + theme.fg(color, row), width), act);
    });
    if (about && lines.length < budget) {
      const source = wrapWithin(plainLine(about), room, Math.min(2, budget - lines.length));
      for (const row of source) lines.push(new Line(" ".repeat(indent) + theme.fg("muted", row), act));
    }
    const hint = isFirst && !isReply(item) ? `  · ${this.#hint()}` : "";
    const [only] = lines;
    if (hint && only && lines.length === 1 && only.width + cellWidth(hint) <= width) only.add(theme.fg("dim", hint));
    return lines;
  }

  #openList(): void {
    const { draft, scope } = this.#options;
    void import("./draft-list.ts").then(({ openDraftList }) => openDraftList(scope, draft));
  }

  #way(what: string): string {
    const { scope } = this.#options;
    const key = scope.shortcut("keys.attachments") || command("attachments");
    return scope.surface.fullscreen ? `click ${what}` : `${key} ${what}`;
  }

  #hint(): string {
    const outside = process.platform === "darwin" ? "⌘-click" : "Ctrl+click";
    return [this.#way("to view"), ...(getCapabilities().hyperlinks ? [`${outside} opens the app`] : [])].join(", ");
  }

  #picture(item: ImageAttachment, width: number, rows: number): string[] {
    const { pngs, scope } = this.#options;
    const { theme } = scope.ctx.ui;
    const protocol = getCapabilities().images;
    const kitty = protocol === "kitty";
    const data = kitty ? pngs.get(item.base64, item.mimeType, () => scope.requestRender()) : item.base64;
    if (!data) return [clip(`   ${theme.fg("dim", "Preparing preview…")}`, width)];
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
