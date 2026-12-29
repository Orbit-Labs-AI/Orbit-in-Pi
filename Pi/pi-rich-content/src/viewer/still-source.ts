import type { Camera, Area } from "./camera.ts";
import type { DrawingScreen } from "./display.ts";

export interface StillSource {
  /** The part of the stage it can use, and the pixels one cell stands for. */
  grid(area: Area, marking?: boolean): Area & { cellWidth: number; cellHeight: number };
  /** Rows that show the camera's view, or a word on why there are none yet. */
  draw(camera: Camera, grid: Area, marking?: boolean): readonly string[] | string;
  /** A terminal rounds the crop and its placement separately, unlike the visual worker. */
  readonly aligned?: boolean;
  describe(): string;
  attach?(screen: DrawingScreen | undefined): void;
  dispose(): void;
}
