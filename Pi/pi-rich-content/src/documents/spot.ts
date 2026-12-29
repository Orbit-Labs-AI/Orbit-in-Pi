import { isRecord } from "../kit/json.ts";

const index = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
const scale = (n: unknown) => typeof n === "number" && n > 0 && n <= 100;

/** A reader's own place, or scroll offsets of a web page. Both cross a process boundary and can come from disk. */
export function validSpot(value: unknown): boolean {
  if (value === undefined || JSON.stringify(value).length > 4096) return false;
  if (Array.isArray(value))
    return (
      value.length <= 8 &&
      value.every(
        (part: unknown) =>
          isRecord(part) &&
          Array.isArray(part.path) &&
          part.path.length <= 100 &&
          part.path.every(index) &&
          Number.isFinite(part.top) &&
          Number.isFinite(part.left),
      )
    );
  if (!isRecord(value) || (value.layer !== undefined && typeof value.layer !== "string")) return false;
  const { scale: zoom, left, gone, offset, sort } = value;
  if (index(value.sheet))
    return scale(zoom) && isRecord(offset) && Number.isFinite(offset.x) && Number.isFinite(offset.y);
  if (!Number.isFinite(left)) return false;
  if (index(value.page))
    return (
      Number.isFinite(gone) &&
      (scale(zoom) ||
        (typeof zoom === "string" &&
          (scale(Number(zoom)) || ["auto", "page-fit", "page-width", "page-actual"].includes(zoom))))
    );
  if (!scale(zoom)) return false;
  if (index(value.section)) return Number.isFinite(gone);
  return (
    index(value.line) &&
    (value.table === undefined ||
      (typeof value.table === "string" &&
        typeof value.filter === "string" &&
        (sort === undefined || (isRecord(sort) && index(sort.i) && (sort.direction === 1 || sort.direction === -1)))))
  );
}
