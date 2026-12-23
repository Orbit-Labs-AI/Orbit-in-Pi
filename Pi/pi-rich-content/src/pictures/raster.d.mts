export const RASTER_LIMITS: { readonly side: number; readonly pixels: number; readonly bytes: number };
export function boundedRaster(bytes: Buffer, mime: string): { widthPx: number; heightPx: number; bytes: Buffer };

export function boundedDimensions(size: { widthPx: number; heightPx: number }): boolean;
export function straightAlpha(pixels: Uint8Array): boolean;
