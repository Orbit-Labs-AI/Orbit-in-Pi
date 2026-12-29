import { isAbsolute } from "node:path";
import { isRecord } from "../kit/json.ts";
import type { Crop } from "../pictures/photo.ts";
import { passageFrom, type Passage } from "./reply.ts";

interface PictureRegion extends Crop {
  readonly picture: string;
  readonly item: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
}

/** The coordinates refer to the complete, upright picture, not a cropped preview or the terminal. */
export function picturePassage(title: string, path: string | undefined, region: PictureRegion): Passage {
  const { x, y, width, height, naturalWidth, naturalHeight } = region;
  return passageFrom({
    text: `Region in pixels from the top left: x=${x}, y=${y}, width=${width}, height=${height}.`,
    source: {
      kind: "document",
      title,
      path: path && isAbsolute(path) ? path : undefined,
      place: `upright picture, ${naturalWidth} by ${naturalHeight} pixels`,
      anchor: JSON.stringify(region),
    },
  })!;
}

export function pictureRegion(anchor?: string): PictureRegion | undefined {
  if (!anchor?.startsWith('{"picture":') || anchor.length > 512) return;
  let value: unknown;
  try {
    value = JSON.parse(anchor);
  } catch {
    return;
  }
  if (!isRecord(value)) return;
  const { picture, item, x, y, width, height, naturalWidth, naturalHeight } = value;
  const pixel = (n: unknown): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000;
  if (
    typeof item !== "string" ||
    typeof picture !== "string" ||
    !/^[a-zA-Z0-9_-]{43}$/.test(picture) ||
    !pixel(x) ||
    !pixel(y) ||
    !pixel(width) ||
    !pixel(height) ||
    !pixel(naturalWidth) ||
    !pixel(naturalHeight) ||
    !width ||
    !height ||
    x + width > naturalWidth ||
    y + height > naturalHeight
  )
    return;
  return { picture, item, x, y, width, height, naturalWidth, naturalHeight };
}
