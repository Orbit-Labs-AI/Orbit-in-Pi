import type { Camera, Area } from "./camera.ts";

export interface StillSource {
  /** The part of the stage it can use, and the pixels one cell stands for. */
  grid(area: Area): Area & { cellWidth: number; cellHeight: number };
  /** Rows that show the camera's view, or a word on why there are none yet. */
  draw(camera: Camera, grid: Area): readonly string[] | string;
  describe(): string;
  suspend?(): void;
  dispose(): void;
}
