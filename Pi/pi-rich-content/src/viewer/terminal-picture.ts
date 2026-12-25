import { Photo, type PhotoSource, type PhotoFrame, type Crop } from "../pictures/photo.ts";
import type { KittyFeedback } from "../terminal/kitty-file.ts";
import type { TerminalWriter } from "../terminal/kitty-frames.ts";
import { KittySlot } from "../terminal/kitty-slot.ts";
import { MAX_PLACEHOLDER_DIMENSION } from "../terminal/kitty-wire.ts";
import type { Area, Camera } from "./camera.ts";
import { cellPixels } from "./cells.ts";
import type { StageHost } from "./stage.ts";
import type { StillSource } from "./still-source.ts";

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const REST_MS = 80;
interface Detail {
  key: string;
  box: Crop;
  width: number;
  height: number;
}

/** Gestures run on the fitted picture. Once they stop, ask for exactly the missing pixels in the current view. */
export class TerminalPicture implements StillSource {
  readonly #host: StageHost;
  readonly #screen: { terminal: TerminalWriter } & Partial<KittyFeedback>;
  readonly #source: PhotoSource;
  readonly #describe: (size: string) => string;
  #slot: KittySlot | undefined;
  #photo: Photo | undefined;
  #preview: PhotoFrame | undefined;
  #failed = false;
  #wanted: Detail | undefined;
  #detail: PhotoFrame | undefined;
  #zoom: KittySlot | undefined;
  readonly #virtual: boolean;
  #drawing = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(
    host: StageHost,
    screen: { terminal: TerminalWriter } & Partial<KittyFeedback>,
    source: PhotoSource,
    describe: (size: string) => string,
    virtual = false,
  ) {
    this.#virtual = virtual;
    this.#host = host;
    this.#screen = screen;
    this.#source = source;
    this.#describe = describe;
  }

  grid(area: Area): Area & { cellWidth: number; cellHeight: number } {
    if (!this.#virtual) return { ...area, ...cellPixels() };
    return {
      columns: Math.min(area.columns, MAX_PLACEHOLDER_DIMENSION),
      rows: Math.min(area.rows, MAX_PLACEHOLDER_DIMENSION),
      ...cellPixels(),
    };
  }

  #newSlot(): KittySlot {
    const screen = this.#screen;
    const feedback = screen.addInputListener ? { addInputListener: screen.addInputListener.bind(screen) } : undefined;
    return new KittySlot(screen.terminal, () => this.#host.changed(), feedback);
  }

  #open(width: number, height: number): void {
    const photo = (this.#photo = new Photo());
    const slot = (this.#slot = this.#newSlot());
    const preview = photo.open(this.#source, { width, height });
    if (!(preview instanceof Promise)) {
      this.#preview = preview;
      slot.keep(preview.png);
      return;
    }
    void preview.then(
      (frame) => {
        if (photo !== this.#photo) return;
        this.#preview = frame;
        slot.keep(frame.png);
        if (!slot.writing) this.#host.changed();
      },
      () => {
        if (photo !== this.#photo) return;
        this.#failed = true;
        this.#host.changed();
      },
    );
  }

  draw(camera: Camera, grid: Area): readonly string[] | string {
    if (this.#failed) return "This picture cannot be decoded.\nClick Open above to view it outside Pi.";
    const viewport = camera.viewport;
    if (!viewport) return "";
    if (!this.#photo) this.#open(viewport.widthPx, viewport.heightPx);
    const preview = this.#preview,
      slot = this.#slot;
    if (!preview || !slot || slot.writing) return "Opening the picture…";
    camera.adopt(preview);
    const view = camera.view();
    if (!view) return "";
    const horizontal = this.#axis(view.x, view.naturalWidth, view.scale, view.widthPx, grid.columns);
    const vertical = this.#axis(view.y, view.naturalHeight, view.scale, view.heightPx, grid.rows);
    const box = { x: horizontal.from, y: vertical.from, width: horizontal.length, height: vertical.length };
    const scale = Math.min(1, view.scale);
    const width = clamp(Math.round(box.width * scale), 1, view.widthPx),
      height = clamp(Math.round(box.height * scale), 1, view.heightPx);
    const need =
      width > Math.ceil((box.width * preview.width) / view.naturalWidth) ||
      height > Math.ceil((box.height * preview.height) / view.naturalHeight);
    const key = [box.x, box.y, box.width, box.height, width, height].join(":");
    this.#target(need ? { key, box, width, height } : undefined);
    const crop = this.#zoom?.writing ? undefined : this.#detail;
    const active = crop && this.#zoom ? this.#zoom : slot;
    if (active !== slot) slot.hide();
    else slot.reveal();
    if (active.writing) return "Opening the picture…";
    const x = Math.min(preview.width - 1, Math.floor((box.x * preview.width) / view.naturalWidth));
    const y = Math.min(preview.height - 1, Math.floor((box.y * preview.height) / view.naturalHeight));
    const place = active.place(
      {
        columns: horizontal.cells,
        rows: vertical.cells,
        x: crop ? 0 : x,
        y: crop ? 0 : y,
        width: crop?.width ?? clamp(Math.round((box.width * preview.width) / view.naturalWidth), 1, preview.width - x),
        height:
          crop?.height ?? clamp(Math.round((box.height * preview.height) / view.naturalHeight), 1, preview.height - y),
      },
      this.#virtual,
    );
    const lines = this.#virtual ? active.cells(horizontal.cells, vertical.cells) : [place];
    return [
      ...Array.from({ length: vertical.first }, () => ""),
      ...lines.map((line) => " ".repeat(horizontal.first) + line),
    ];
  }

  #target(wanted: Detail | undefined): void {
    if (this.#wanted?.key === wanted?.key) return;
    clearTimeout(this.#timer);
    this.#wanted = wanted;
    this.#detail = undefined;
    this.#zoom?.dispose();
    this.#zoom = undefined;
    if (wanted)
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        this.#sharpen();
      }, REST_MS);
  }

  #sharpen(): void {
    const target = this.#wanted,
      photo = this.#photo;
    if (this.#drawing || !target || !photo) return;
    this.#drawing = true;
    const zoom = (this.#zoom = this.#newSlot());
    void photo
      .crop(target.box, { width: target.width, height: target.height })
      .then(
        (frame) => {
          if (photo !== this.#photo || target !== this.#wanted) return;
          this.#detail = frame;
          zoom.keep(frame.png);
          if (!zoom.writing) this.#host.changed();
        },
        () => {
          if (photo === this.#photo)
            this.#host.notice("Could not sharpen this part of the picture; showing the preview instead.");
        },
      )
      .finally(() => {
        if (photo !== this.#photo) return;
        this.#drawing = false;
        if (target !== this.#wanted && !this.#timer) this.#sharpen();
      });
  }

  #axis(
    offset: number,
    natural: number,
    scale: number,
    viewport: number,
    cells: number,
  ): { first: number; cells: number; from: number; length: number } {
    const cell = viewport / cells;
    const shown = Math.min(natural * scale, viewport);
    const first = clamp(Math.round(offset / cell), 0, cells - 1);
    const from = clamp(Math.round(-offset / scale), 0, natural - 1);
    return {
      first,
      cells: clamp(Math.round(shown / cell), 1, cells - first),
      from,
      length: clamp(Math.round(shown / scale), 1, natural - from),
    };
  }

  describe(): string {
    const frame = this.#preview;
    return this.#describe(frame ? `${frame.naturalWidth}×${frame.naturalHeight}` : "");
  }

  suspend(): void {
    clearTimeout(this.#timer);
    this.#wanted = this.#detail = this.#preview = undefined;
    this.#photo?.dispose();
    this.#photo = undefined;
    this.#zoom?.dispose();
    this.#zoom = undefined;
    this.#slot?.dispose();
    this.#slot = undefined;
    this.#drawing = this.#failed = false;
  }

  dispose(): void {
    this.suspend();
  }
}
