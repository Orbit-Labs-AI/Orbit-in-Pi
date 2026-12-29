import {
  matchesKey,
  visibleWidth,
  type KeyId,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { visualViewport } from "../pictures/visual-geometry.mjs";
import { Camera, type Area } from "./camera.ts";
import type { DrawingScreen } from "./display.ts";
import { PictureSelection, type PictureInfo } from "./picture-selection.ts";
import { messageRows, type Stage, type StageButton, type StageHost } from "./stage.ts";
import type { StillSource } from "./still-source.ts";

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/** Pan steps are tenths of the view. */
const KEYS: readonly { keys: readonly KeyId[]; run(camera: Camera, area: Area): void; cropped?: true }[] = [
  { keys: ["+", "="], run: (camera) => camera.zoomTo(camera.zoom * 1.25) },
  { keys: ["-"], run: (camera) => camera.zoomTo(camera.zoom / 1.25) },
  { keys: ["0"], run: (camera) => camera.fit() },
  {
    keys: ["1"],
    run: (camera) => {
      camera.original();
    },
  },
  { keys: ["left"], run: (camera, area) => camera.pan(-area.columns / 10, 0, area), cropped: true },
  { keys: ["right"], run: (camera, area) => camera.pan(area.columns / 10, 0, area), cropped: true },
  { keys: ["up"], run: (camera, area) => camera.pan(0, -area.rows / 10, area), cropped: true },
  { keys: ["down"], run: (camera, area) => camera.pan(0, area.rows / 10, area), cropped: true },
];

/** A picture or diagram to look at closely: the wheel zooms where the pointer is, dragging moves it. */
export class StillStage implements Stage {
  readonly buttons: readonly StageButton[];
  readonly #host: StageHost;
  readonly #source: StillSource;
  readonly #camera: Camera;
  readonly #info: PictureInfo;
  #regions: PictureSelection | undefined;
  #shown = false;
  #area: Area = { columns: 1, rows: 1 };
  #origin = { x: 0, y: 0 };
  #drag: { x: number; y: number } | undefined;

  constructor(host: StageHost, source: StillSource, info: PictureInfo) {
    this.#info = info;
    this.#host = host;
    this.#source = source;
    this.#camera = new Camera(() => host.changed());
    const camera = this.#camera;
    this.buttons = [
      { label: "−", name: "Smaller", key: "-", run: () => camera.zoomTo(camera.zoom / 1.25) },
      { label: "+", name: "Larger", key: "+", run: () => camera.zoomTo(camera.zoom * 1.25) },
      { label: "Fit", name: "Fit into the viewer", key: "0", run: () => camera.fit() },
      {
        label: "1:1",
        name: "Full size",
        key: "1",
        run: () => {
          if (!camera.original()) host.changed();
        },
      },
    ];
  }

  get selecting(): boolean {
    return this.#regions?.active === true;
  }
  get inUse(): boolean {
    return this.selecting;
  }
  get holdsEscape(): boolean {
    return this.selecting;
  }
  get #selection(): PictureSelection {
    return (this.#regions ??= new PictureSelection(this.#host, this.#info));
  }
  select(): void {
    this.#drag = undefined;
    this.#selection.toggle();
    const view = this.#camera.view();
    if (this.#shown && view) this.#selection.position(view, this.#area, !!this.#source.aligned);
  }
  revealRegion(anchor: string): void {
    this.#camera.fit();
    this.#selection.reveal(anchor);
  }
  selectionBar(width: number) {
    return this.#regions?.bar(width);
  }

  render(area: Area): readonly string[] {
    const camera = this.#camera;
    const marking = this.selecting || this.#info.waiting().length > 0;
    const grid = this.#source.grid(area, marking);
    this.#area = { columns: grid.columns, rows: grid.rows };
    const viewport = visualViewport(grid.columns, grid.rows, grid.cellWidth, grid.cellHeight);
    camera.fill(viewport, viewport.widthPx / (viewport.columns * grid.cellWidth));
    let drawn = this.#source.draw(camera, grid, marking);
    this.#shown = typeof drawn !== "string";
    if (typeof drawn === "string") return messageRows(this.#host, area, drawn);
    const view = marking && camera.view();
    if (view) drawn = this.#selection.draw(drawn, view, grid, !!this.#source.aligned);
    const width = drawn.reduce((most, row) => Math.max(most, visibleWidth(row)), 0);
    // Only previews are smaller than the stage; everything else places itself inside its grid.
    this.#origin =
      grid.columns < area.columns || grid.rows < area.rows
        ? { x: Math.floor((area.columns - width) / 2), y: Math.floor((area.rows - drawn.length) / 2) }
        : { x: 0, y: 0 };
    const { x, y } = this.#origin;
    return x || y ? [...Array.from({ length: y }, () => ""), ...drawn.map((row) => " ".repeat(x) + row)] : drawn;
  }

  status(): string {
    const view = this.#camera.view();
    const scale = view ? `${Math.round((view.scale / this.#camera.density) * 100)}%` : "";
    return [this.#source.describe(), scale].filter(Boolean).join(" · ");
  }

  hint(): string {
    return this.selecting
      ? "Space sets a corner · arrows move · Enter replies · Esc ends selection"
      : "wheel or +/− zoom · drag or arrows move · 0 fit · 1 full size";
  }

  key(data: string): boolean {
    if (this.#regions?.key(data)) return true;
    const command = KEYS.find((entry) => entry.keys.some((key) => matchesKey(data, key)));
    if (!command || (command.cropped && !this.#camera.cropped)) return false;
    command.run(this.#camera, this.#area);
    return true;
  }

  mouse(event: TuiMouseEvent): TuiMouseEventResult {
    const camera = this.#camera,
      area = this.#area;
    if (this.#shown && !this.selecting && event.type === "press" && event.button === "left" && event.alt) this.select();
    if (
      this.#shown &&
      this.#regions &&
      (this.selecting || this.#info.waiting().length) &&
      this.#regions.pointer({ ...event, x: event.x - this.#origin.x, y: event.y - this.#origin.y })
    ) {
      return event.type === "press"
        ? { handled: true, capture: true, focus: true, render: false }
        : { handled: true, render: false };
    }
    if (this.selecting && !this.#shown) return { handled: true, render: false };
    const x = clamp((event.x - this.#origin.x + 0.5) / area.columns, 0, 1),
      y = clamp((event.y - this.#origin.y + 0.5) / area.rows, 0, 1);
    if (event.type === "wheel") {
      const delta = Number.isFinite(event.wheelDelta) ? clamp(event.wheelDelta ?? 0, -4, 4) : 0;
      if (event.shift) camera.pan(delta, 0, area);
      else camera.zoomTo(camera.zoom * 1.12 ** -delta, x, y);
    } else if (event.type === "press" && event.button === "left") {
      this.#drag = { x: event.screenX, y: event.screenY };
      return { handled: true, render: false, capture: true, focus: true };
    } else if (event.type === "drag" && this.#drag) {
      camera.pan(this.#drag.x - event.screenX, this.#drag.y - event.screenY, area);
      this.#drag = { x: event.screenX, y: event.screenY };
    } else if (event.type === "release") this.#drag = undefined;
    else if (event.type === "click" && event.clickCount === 2) {
      if (camera.zoom === 1) camera.original(x, y);
      else camera.fit();
    }
    return { handled: true, render: false };
  }

  attach(screen: DrawingScreen | undefined): void {
    this.#source.attach?.(screen);
  }

  dispose(): void {
    this.#source.dispose();
  }
}
