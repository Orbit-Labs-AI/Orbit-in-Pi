import type { Thumbnail } from "./thumbnails.ts";
import type { cameraGeometry } from "./visual-geometry.mjs";

export type VisualSource = { kind: "mermaid" | "image"; source: string };
export type VisualView = ReturnType<typeof cameraGeometry>;
export interface VisualRequest extends VisualSource {
  widthPx: number;
  heightPx: number;
  columns: number;
  rows: number;
  zoom?: number;
  centerX?: number;
  centerY?: number;
  theme?: "dark" | "light";
}
export interface VisualFrame {
  /** Canonical base64 PNG of only the bounded viewport. */
  data: string;
  widthPx: number;
  heightPx: number;
  view: VisualView;
  thumbnail: Thumbnail;
}
export type VisualState =
  | { state: "loading"; key: string }
  | { state: "ready"; key: string; frame: VisualFrame }
  | { state: "error"; key: string; message: string };
