export const RASTER_LIMITS: { readonly side: number; readonly pixels: number; readonly bytes: number };
export const PHOTO_LIMITS: typeof RASTER_LIMITS;
export function boundedRaster(
  bytes: Buffer,
  mime: string,
  limits?: typeof RASTER_LIMITS,
): { widthPx: number; heightPx: number; bytes: Buffer; turn?: number | undefined };

export function boundedDimensions(size: { widthPx: number; heightPx: number }, limits?: typeof RASTER_LIMITS): boolean;
export function straightAlpha(pixels: Uint8Array): boolean;
