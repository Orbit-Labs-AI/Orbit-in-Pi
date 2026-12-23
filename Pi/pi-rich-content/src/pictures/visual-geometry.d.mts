export interface CameraGeometry {
  naturalWidth: number;
  naturalHeight: number;
  widthPx: number;
  heightPx: number;
  fit: number;
  scale: number;
  zoom: number;
  x: number;
  y: number;
  centerX: number;
  centerY: number;
}
export function cameraGeometry(
  naturalWidth: number,
  naturalHeight: number,
  widthPx: number,
  heightPx: number,
  zoom?: number,
  centerX?: number,
  centerY?: number,
): CameraGeometry;
export function visualViewport(
  columns: number,
  rows: number,
  cellWidth: number,
  cellHeight: number,
): { columns: number; rows: number; widthPx: number; heightPx: number };
