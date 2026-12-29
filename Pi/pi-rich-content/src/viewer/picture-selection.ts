import { compositeTuiLine, isKeyRepeat, matchesKey, type KeyId, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { BlockSet, type Way } from "../documents/page/block-set.mjs";
import type { Crop } from "../pictures/photo.ts";
import type { VisualView } from "../pictures/visual-types.ts";
import { BlockBar } from "../replies/block-bar.ts";
import { picturePassage, pictureRegion } from "../replies/picture-region.ts";
import type { WaitingReply } from "../replies/reply.ts";
import { framing, type Area } from "./camera.ts";
import type { StageHost } from "./stage.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}
export interface PictureInfo {
  readonly title: string;
  readonly item: string;
  readonly path?: string | undefined;
  identity(): string;
  waiting(): readonly WaitingReply[];
  key(action: "reply" | "aside"): string;
}

type Frame = ReturnType<typeof framing>;
type Axis = Frame["horizontal"];
const arrows = ["left", "right", "up", "down"] as const;
const clamp = (p: number, low: number, high: number) => Math.min(high, Math.max(low, p));
const center = (axis: Axis) => Math.floor(axis.first + axis.cells / 2);

function pixels(axis: Axis, cell: number, inside: boolean): [number, number] | undefined {
  const { first, cells, from, length } = axis;
  if (!inside && (cell + 1 <= first || cell >= first + cells)) return;
  const at = (n: number) => from + ((n - first) * length) / cells;
  const start = clamp(Math.floor(at(cell)), from, from + length - 1);
  const end = clamp(Math.ceil(at(cell + 1)), start + 1, from + length);
  return [start, end - start];
}

function visible(axis: Axis, from: number, length: number): [number, number] {
  const cell = (pixel: number) => axis.first + ((pixel - axis.from) * axis.cells) / axis.length;
  return [Math.floor(cell(from)), Math.ceil(cell(from + length)) - 1];
}

function includes(one: Crop, other: Crop): boolean {
  return (
    one.x <= other.x &&
    one.y <= other.y &&
    one.x + one.width >= other.x + other.width &&
    one.y + one.height >= other.y + other.height
  );
}

function between(a: Crop, b: Crop): Crop {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

interface Pending {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly reply: WaitingReply;
}

/** The view changes between gestures, but a region stays in the pixels of the upright original. */
export class PictureSelection {
  readonly #host: StageHost;
  readonly #picture: PictureInfo;
  readonly #set = new BlockSet<Crop, Point>({
    at: (point) => this.#cell(point),
    spot: (point, from) => this.#cell(point, !!from),
    key: ({ x, y, width, height }) => [x, y, width, height].join(":"),
    step: (_block, way) => this.#cell(this.#step(way), true),
    span: (from, to) => [between(from, to)],
    holds: includes,
  });
  readonly #bar: BlockBar;
  #frame: Frame | undefined;
  #view: VisualView | undefined;
  #grid: Area = { columns: 1, rows: 1 };
  #pending: Pending[] = [];
  #point: Point | undefined;
  #keyboard = false;
  active = false;

  constructor(host: StageHost, picture: PictureInfo) {
    this.#host = host;
    this.#picture = picture;
    this.#bar = new BlockBar({
      reply: () => this.#reply(false),
      aside: () => this.#reply(true),
      copy: () => this.#copy(),
      clear: () => {
        this.#set.clear();
        this.#keyboard = false;
        host.changed();
      },
      done: () => this.toggle(),
    });
  }

  reveal(anchor: string): void {
    const region = pictureRegion(anchor);
    if (!region || region.picture !== this.#picture.identity()) {
      this.#host.notice("This picture has changed. The original region was not marked.");
      return;
    }
    const { x, y, width, height } = region;
    if (!this.active) this.toggle();
    this.#set.add({ x, y, width, height });
    this.#host.changed();
  }

  toggle(): void {
    this.active = !this.active;
    this.#set.cancel();
    this.#bar.blur();
    this.#keyboard = false;
    this.#host.changed();
  }

  bar(width: number) {
    if (!this.active) return undefined;
    const name = this.#set.dragging ? "Space ends the region" : "Drag over a region, or press Space at two corners";
    return this.#bar.draw(width, this.#host.theme(), { count: this.#set.chosen.length, unit: "region", name });
  }

  #cell({ x, y }: Point, inside = false): Crop | undefined {
    const frame = this.#frame;
    if (!frame) return;
    const a = pixels(frame.horizontal, x, inside);
    const b = pixels(frame.vertical, y, inside);
    return a && b && { x: a[0], y: b[0], width: a[1], height: b[1] };
  }

  #step(way: Way): Point {
    const { x, y } = this.#point!;
    const { horizontal: h, vertical: v } = this.#frame!;
    const move = (p: number, by: number, axis: Axis, cells: number) =>
      clamp(p + by, Math.max(0, Math.floor(axis.first)), Math.min(cells, Math.ceil(axis.first + axis.cells)) - 1);
    this.#point = {
      x: move(x, Number(way === "right") - Number(way === "left"), h, this.#grid.columns),
      y: move(y, Number(way === "down") - Number(way === "up"), v, this.#grid.rows),
    };
    return this.#point;
  }

  key(data: string): boolean {
    if (!this.active) return false;
    if (matchesKey(data, "escape")) {
      if (!this.#set.cancel()) this.toggle();
      this.#keyboard = false;
      return true;
    }
    if (this.#bar.key(data)) return true;
    const act = (["reply", "aside"] as const).find((action) => {
      const key = this.#picture.key(action);
      return key && matchesKey(data, key as KeyId);
    });
    if (act) {
      if (!isKeyRepeat(data)) this.#reply(act === "aside");
      return true;
    }
    const way = arrows.find((one) => matchesKey(data, one) || matchesKey(data, ("shift+" + one) as KeyId));
    if (!way && !matchesKey(data, "space")) return false;
    this.#bar.blur();
    if (!this.#point || !this.#frame) return true;
    if (way) {
      if (this.#set.dragging) this.#set.drag(this.#step(way));
      else this.#set.move(way, !matchesKey(data, way));
    } else if (!isKeyRepeat(data)) {
      this.#keyboard = !this.#set.dragging;
      if (this.#keyboard) this.#set.press(this.#point);
      else this.#set.release(this.#point);
    }
    return true;
  }

  pointer(event: TuiMouseEvent): boolean {
    const { x, y, type } = event;
    if (!this.#frame || type === "wheel") return false;
    const point = { x, y };
    const hit = this.#cell(point);
    if (!this.active) {
      if (type !== "press" || event.button !== "left" || !hit) return false;
      const found = this.#pending.findLast(
        ({ left, top, right, bottom }) => x >= left && x <= right && y >= top && y <= bottom,
      );
      if (!found) return false;
      this.#host.chat.quote(found.reply, false);
      this.#host.leave();
      return true;
    }
    if (type === "move" && this.#keyboard) return true;
    if (type === "press") {
      if (event.button !== "left") return true;
      this.#keyboard = false;
      this.#bar.blur();
      this.#set.press(point);
    } else if (type === "release") this.#set.release(point);
    else if ((type === "move" || type === "drag") && !this.#set.hover(point)) return true;
    if (hit) this.#point = point;
    this.#host.changed();
    return true;
  }

  #chosen() {
    const view = this.#view;
    if (!view) return;
    this.#set.release();
    this.#keyboard = false;
    const blocks = this.#set.chosen.map(({ block }) => block);
    if (!blocks.length && this.#set.cursor) blocks.push(this.#set.cursor);
    if (!blocks.length) return;
    const { naturalWidth, naturalHeight } = view;
    const picture = this.#picture.identity();
    const quote = (crop: Crop) =>
      picturePassage(this.#picture.title, this.#picture.path, {
        picture,
        item: this.#picture.item,
        naturalWidth,
        naturalHeight,
        ...crop,
      });
    const [first, ...rest] = blocks.map(quote);
    return first ? ([first, ...rest] as const) : undefined;
  }

  #copy() {
    const chosen = this.#chosen();
    if (!chosen) return this.#host.notice("Choose a region first");
    this.#host.copy(chosen.map(({ source, text }) => source.title + ", " + source.place + "\n" + text).join("\n\n"));
  }

  #reply(aside: boolean) {
    const passages = this.#chosen();
    if (!passages) return this.#host.notice("Choose a region first");
    this.#host.chat.quote({ passages, comment: "" }, aside);
    this.#set.clear();
    this.toggle();
    if (!aside) this.#host.leave();
  }

  position(view: VisualView, grid: Area, aligned: boolean): void {
    const changed =
      !this.#view ||
      view.scale !== this.#view.scale ||
      view.x !== this.#view.x ||
      view.y !== this.#view.y ||
      grid.columns !== this.#grid.columns ||
      grid.rows !== this.#grid.rows;
    this.#grid = grid;
    this.#view = view;
    const frame = framing(view, grid, aligned);
    this.#frame = frame;
    if (this.active && (changed || !this.#point || !this.#cell(this.#point))) {
      this.#point = {
        x: clamp(center(frame.horizontal), 0, grid.columns - 1),
        y: clamp(center(frame.vertical), 0, grid.rows - 1),
      };
      this.#set.goTo(this.#cell(this.#point));
    }
  }

  draw(rows: readonly string[], view: VisualView, grid: Area, aligned: boolean): readonly string[] {
    this.position(view, grid, aligned);
    const { naturalWidth, naturalHeight } = view;
    const frame = this.#frame!;
    this.#pending = [];
    const shown = [...rows];
    const paint = (crop: Crop, label: string, reply?: WaitingReply) => {
      const [x, right] = visible(frame.horizontal, crop.x, crop.width);
      const [y, bottom] = visible(frame.vertical, crop.y, crop.height);
      const { theme } = this.#host;
      const put = (row: number, from: number, text: string) => {
        if (row < 0 || row >= grid.rows || from >= grid.columns || from + text.length <= 0) return;
        const cells = text.slice(Math.max(0, -from), grid.columns - from);
        const tint = theme().bg("selectedBg", theme().fg("accent", cells));
        shown[row] = compositeTuiLine(shown[row] ?? "", tint, Math.max(0, from), cells.length, grid.columns);
      };
      const left = Math.max(0, x),
        last = Math.min(grid.columns - 1, right);
      if (last < left || bottom < 0 || y >= grid.rows) return;
      // A border cell can be partly outside the original pixels, especially after zooming.
      if (reply) this.#pending.push({ left, top: y, right: last, bottom, reply });
      if (last === left || y === bottom) {
        for (let row = Math.max(y, 0); row <= Math.min(bottom, grid.rows - 1); row++)
          put(row, left, "▧".repeat(last - left + 1));
        return;
      }
      const span = last - left - 1;
      const rule = (a: string, b: string, tag: string) => a + tag.slice(0, span).padEnd(span, "─") + b;
      put(y, left, rule("╭", "╮", label));
      put(bottom, left, rule("╰", "╯", ""));
      for (let row = Math.max(y + 1, 0); row < Math.min(bottom, grid.rows); row++) {
        put(row, x, "│");
        put(row, right, "│");
      }
    };
    for (const reply of this.#picture.waiting()) {
      for (const { source } of reply.passages) {
        const region = pictureRegion(source.anchor);
        if (!region || region.naturalWidth !== naturalWidth || region.naturalHeight !== naturalHeight) continue;
        const same =
          source.path && this.#picture.path ? source.path === this.#picture.path : region.item === this.#picture.item;
        if (same && region.picture === this.#picture.identity()) paint(region, "#" + reply.id, reply);
      }
    }
    if (this.active) {
      this.#set.chosen.forEach(({ block }, index) => paint(block, String(index + 1)));
      if (!this.#set.dragging && this.#set.cursor && !this.#set.has(this.#set.cursor)) paint(this.#set.cursor, "");
    }
    return shown;
  }
}
