import { cameraGeometry } from "../pictures/visual-geometry.mjs";
import type { VisualPainter } from "../pictures/visual-painter.ts";
import type { VisualFrame, VisualRequest, VisualSource, VisualState, VisualView } from "../pictures/visual-types.ts";
import type { Area, Camera } from "./camera.ts";
import { cellPixels } from "./cells.ts";
import type { DrawingScreen } from "./display.ts";
import type { StageHost } from "./stage.ts";
import type { StillSource } from "./still-source.ts";

/**
 * Validate a ready result against the requested camera, not just its dimensions. Completed work only asks for a new
 * look, so a late one cannot bring back an old camera.
 */
function matchesFrame(frame: VisualFrame, request: VisualRequest): boolean {
  try {
    if (frame.widthPx !== request.widthPx || frame.heightPx !== request.heightPx) return false;
    const expected = cameraGeometry(
      frame.view.naturalWidth,
      frame.view.naturalHeight,
      request.widthPx,
      request.heightPx,
      request.zoom,
      request.centerX,
      request.centerY,
    );
    return (Object.keys(expected) as (keyof VisualView)[]).every(
      (key) =>
        Number.isFinite(frame.view[key]) &&
        Math.abs(frame.view[key] - expected[key]) <= 1e-8 * Math.max(1, Math.abs(expected[key])),
    );
  } catch {
    return false;
  }
}

interface DrawingBackend {
  readonly painter: VisualPainter;
  request(request: VisualRequest): VisualState;
  disposed(): void;
}

/** A diagram, or a picture where the terminal cannot scale one: drawn anew for every view by the visual worker. */
export class RenderedVisual implements StillSource {
  readonly #host: StageHost;
  readonly #source: VisualSource;
  readonly #painter: VisualPainter;
  readonly #request: (request: VisualRequest) => VisualState;
  readonly #label: string;
  readonly #disposed: () => void;
  /** Only bounded request signatures by cache key, never a history of sources or frames. */
  readonly #known = new Map<string, string>();
  #signature = "";
  #expected: string | undefined;
  /** Pi draws the viewer in every frame: the source is hashed again only for a new view or after work finished. */
  #dirty = true;
  #state: VisualState | undefined;
  #painted: { state: VisualState; columns: number; rows: number; lines: readonly string[] } | undefined;

  constructor(host: StageHost, source: VisualSource, backend: DrawingBackend, label: string) {
    this.#host = host;
    this.#source = source;
    this.#painter = backend.painter;
    this.#request = backend.request;
    this.#disposed = backend.disposed;
    this.#label = label;
  }

  /** Work finished, so the answer to the last request may have changed. */
  refresh(): void {
    this.#dirty = true;
    this.#host.changed();
  }

  /** ANSI previews draw half blocks, one pixel wide and two high, in a bounded area. */
  grid(area: Area): Area & { cellWidth: number; cellHeight: number } {
    if (this.#painter.mode() !== "kitty")
      return { columns: Math.min(area.columns, 64), rows: Math.min(area.rows, 20), cellWidth: 1, cellHeight: 2 };
    return { columns: Math.min(area.columns, 240), rows: Math.min(area.rows, 100), ...cellPixels() };
  }

  draw(camera: Camera, grid: Area): readonly string[] | string {
    const mode = this.#painter.mode();
    if (mode === "off") return "Pictures are off (terminal.showImages).";
    const { viewport } = camera;
    if (!viewport) return "";
    const { zoom, centerX, centerY } = camera,
      theme = this.#host.theme().appearance;
    const request: VisualRequest = { ...this.#source, ...viewport, zoom, centerX, centerY, theme };
    const signature = [
      mode,
      viewport.columns,
      viewport.rows,
      viewport.widthPx,
      viewport.heightPx,
      zoom,
      centerX,
      centerY,
      theme,
    ].join(":");
    if (signature !== this.#signature) {
      this.#signature = signature;
      this.#expected = undefined;
      this.#dirty = true;
    }
    if (this.#dirty) {
      this.#dirty = false;
      const answer = this.#request(request);
      this.#state = answer.state === "error" || this.#current(answer, request, signature) ? answer : undefined;
    }
    const state = this.#state;
    if (state?.state === "error") return "This cannot be drawn: check Chrome and the source.";
    if (state?.state !== "ready") return "Drawing…";
    camera.adopt(state.frame.view);
    // An original-size request waited for the natural size and needs another frame.
    if (!camera.shows(state.frame.view)) return "Drawing…";
    const last = this.#painted;
    if (last?.state === state && last.columns === grid.columns && last.rows === grid.rows) return last.lines;
    const lines = this.#painter.paint(state.frame, state.key, grid.columns, grid.rows);
    // A refused upload turns the painter to its text preview, which needs a smaller frame.
    if (!lines || this.#painter.mode() !== mode) {
      this.#host.changed();
      return "Drawing…";
    }
    this.#painted = { state, columns: grid.columns, rows: grid.rows, lines };
    return lines;
  }

  /** Whether this answer belongs to the camera's current view. */
  #current(state: VisualState, request: VisualRequest, signature: string): boolean {
    const previous = this.#known.get(state.key);
    if (
      (previous !== undefined && previous !== signature) ||
      (this.#expected !== undefined && this.#expected !== state.key)
    )
      return false;
    if (state.state === "ready" && !matchesFrame(state.frame, request)) return false;
    this.#known.set(state.key, signature);
    this.#expected = state.key;
    if (this.#known.size > 64) this.#known.delete(this.#known.keys().next().value as string);
    return true;
  }

  describe(): string {
    return this.#label;
  }

  attach(screen: DrawingScreen | undefined): void {
    this.#painted = undefined;
    this.#painter.clear();
    this.#painter.detach();
    if (screen) this.#painter.attach(screen.terminal);
  }

  dispose(): void {
    this.#disposed();
    this.#painter.dispose();
  }
}
