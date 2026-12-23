import { cameraGeometry, visualViewport } from "../pictures/visual-geometry.mjs";
import type { VisualView } from "../pictures/visual-types.ts";

export interface Area {
  columns: number;
  rows: number;
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const zoomLimit = (value: number): number => clamp(value, 0.25, 4096);

/** Zoom and center over a picture's natural size, inside the current pixel viewport. */
export class Camera {
  zoom = 1;
  centerX = 0.5;
  centerY = 0.5;
  viewport: ReturnType<typeof visualViewport> | undefined;
  /** Viewport pixels per pixel of the screen: below 1 where the viewport's pixel budget is smaller than the screen. */
  density = 1;
  #natural: { width: number; height: number } | undefined;
  /** An original-size request made before the picture's size was known. */
  #originalPending = false;
  readonly #changed: () => void;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  view(): VisualView | undefined {
    const natural = this.#natural,
      viewport = this.viewport;
    return natural && viewport
      ? cameraGeometry(
          natural.width,
          natural.height,
          viewport.widthPx,
          viewport.heightPx,
          this.zoom,
          this.centerX,
          this.centerY,
        )
      : undefined;
  }

  /** Whether part of the picture is outside the view, so the arrow keys move it. */
  get cropped(): boolean {
    const view = this.view();
    return (
      view !== undefined &&
      (view.naturalWidth * view.scale > view.widthPx + 1 || view.naturalHeight * view.scale > view.heightPx + 1)
    );
  }

  settle(): void {
    const current = this.view();
    if (current) {
      this.centerX = current.centerX;
      this.centerY = current.centerY;
    }
  }

  #move(zoom: number, x = this.centerX, y = this.centerY): void {
    const nextZoom = zoomLimit(zoom);
    let nextX = x,
      nextY = y;
    const natural = this.#natural,
      viewport = this.viewport;
    if (natural && viewport) {
      const next = cameraGeometry(natural.width, natural.height, viewport.widthPx, viewport.heightPx, nextZoom, x, y);
      nextX = next.centerX;
      nextY = next.centerY;
    }
    if (this.zoom === nextZoom && this.centerX === nextX && this.centerY === nextY) return;
    this.zoom = nextZoom;
    this.centerX = nextX;
    this.centerY = nextY;
    this.#changed();
  }

  /** Zoom while keeping the point at (x, y), in viewport fractions, in place. */
  zoomTo(value: number, x = 0.5, y = 0.5): void {
    this.#originalPending = false;
    const before = this.view(),
      nextZoom = zoomLimit(value);
    if (!before) {
      this.#move(nextZoom);
      return;
    }
    const px = x * before.widthPx,
      py = y * before.heightPx;
    const nextScale = before.fit * nextZoom;
    this.#move(
      nextZoom,
      (px - before.x) / (before.naturalWidth * before.scale) -
        (px - before.widthPx / 2) / (before.naturalWidth * nextScale),
      (py - before.y) / (before.naturalHeight * before.scale) -
        (py - before.heightPx / 2) / (before.naturalHeight * nextScale),
    );
  }

  pan(dx: number, dy: number, area: Area): void {
    const current = this.view();
    if (!current) return;
    this.#move(
      this.zoom,
      current.centerX +
        (clamp(dx, -area.columns, area.columns) * current.widthPx) /
          area.columns /
          (current.naturalWidth * current.scale),
      current.centerY +
        (clamp(dy, -area.rows, area.rows) * current.heightPx) / area.rows / (current.naturalHeight * current.scale),
    );
  }

  fit(): void {
    this.#originalPending = false;
    this.#move(1, 0.5, 0.5);
  }

  /** Show the picture at its natural size, around a point; false defers that until its size is known. */
  original(x = 0.5, y = 0.5): boolean {
    const current = this.view();
    if (current) {
      this.zoomTo(this.density / current.fit, x, y);
      return true;
    }
    this.#originalPending = true;
    return false;
  }

  adopt(natural: Pick<VisualView, "naturalWidth" | "naturalHeight">): void {
    this.#natural = { width: natural.naturalWidth, height: natural.naturalHeight };
    const view = this.view();
    if (!this.#originalPending || !view) return;
    this.#originalPending = false;
    this.zoomTo(this.density / view.fit);
  }

  shows(view: VisualView): boolean {
    const now = this.view();
    return now?.zoom === view.zoom && now.centerX === view.centerX && now.centerY === view.centerY;
  }
}
