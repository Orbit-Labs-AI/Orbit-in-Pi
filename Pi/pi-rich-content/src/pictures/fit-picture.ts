import { getImageDimensions } from "@earendil-works/pi-tui";
import { detectImageMime, PictureProblem } from "./assets.ts";
import { boundedRaster, RASTER_LIMITS, PHOTO_LIMITS } from "./raster.mjs";

export const PICTURE_BYTES = 32 * 1024 * 1024;
const PICTURE_PIXELS = PHOTO_LIMITS.pixels;
/** Every format tells its size within its first bytes; a JPEG may have a profile before it. */
const HEADER_BYTES = 2 * 1024 * 1024;

/** Pi decodes all the base64 passed to it, even for a PNG whose size occupies eight bytes. */
export function imageSize(data: string, mime: string) {
  const size = getImageDimensions(data.slice(0, mime === "image/jpeg" ? 65536 : 96), mime);
  if (size || mime !== "image/jpeg" || data.length <= 65536) return size ?? undefined;
  return getImageDimensions(data.slice(0, 4 * Math.ceil(HEADER_BYTES / 3)), mime) ?? undefined;
}

function fittedSize(width: number, height: number): { maxWidth: number; maxHeight: number } {
  const { side, pixels } = RASTER_LIMITS,
    scale = Math.min(1, side / width, side / height, Math.sqrt(pixels / (width * height)));
  return { maxWidth: Math.max(1, Math.floor(width * scale)), maxHeight: Math.max(1, Math.floor(height * scale)) };
}

export async function fitPicture(
  bytes: Buffer,
): Promise<{ bytes: Buffer; mime: string; widthPx: number; heightPx: number }> {
  const kind = detectImageMime(bytes);
  if (!kind) throw new PictureProblem("it is no PNG, JPEG, GIF or WebP picture");
  const mime = `image/${kind}`;
  try {
    return { ...boundedRaster(bytes, mime), mime };
  } catch {
    // Pi can also turn a large image or an animation into a plain still.
  }
  const size = getImageDimensions(bytes.subarray(0, HEADER_BYTES).toString("base64"), mime);
  if (!size || size.widthPx < 1 || size.heightPx < 1) throw new PictureProblem("it cannot be decoded");
  const { widthPx, heightPx } = size;
  if (widthPx * heightPx > PICTURE_PIXELS) {
    throw new PictureProblem(
      `it has ${Math.round((widthPx * heightPx) / 1_000_000)} megapixels, and ${PICTURE_PIXELS / 1_000_000} are the most`,
    );
  }
  // Asking for one pixel less forces Pi to re-encode an otherwise small but unsuitable image.
  const { maxWidth, maxHeight } = fittedSize(widthPx, heightPx);
  const { resizeImage } = await import("@earendil-works/pi-coding-agent");
  const fitted = await resizeImage(bytes, mime, {
    maxWidth: Math.min(maxWidth, Math.max(1, widthPx - 1)),
    maxHeight,
    maxBytes: RASTER_LIMITS.bytes,
    jpegQuality: 90,
  });
  if (!fitted) throw new PictureProblem("it cannot be decoded");
  try {
    return { ...boundedRaster(Buffer.from(fitted.data, "base64"), fitted.mimeType), mime: fitted.mimeType };
  } catch {
    throw new PictureProblem("it cannot be decoded");
  }
}

export async function pictureUrl(bytes: Buffer): Promise<string> {
  const picture = await fitPicture(bytes);
  return `data:${picture.mime};base64,${picture.bytes.toString("base64")}`;
}

export function pictureProblem(error: unknown): string {
  if (error instanceof PictureProblem) return error.message;
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
    ? "there is no such file"
    : "its file cannot be read";
}
