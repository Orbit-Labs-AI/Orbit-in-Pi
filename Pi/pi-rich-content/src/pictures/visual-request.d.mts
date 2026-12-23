import type { VisualRequest } from "./visual-types.ts";

export const VISUAL_ERROR: string;
export function visualRequest(request: unknown): Required<VisualRequest>;
export function thumbnailSize(request: Pick<VisualRequest, "columns" | "rows" | "widthPx" | "heightPx">): {
  widthPx: number;
  heightPx: number;
};
