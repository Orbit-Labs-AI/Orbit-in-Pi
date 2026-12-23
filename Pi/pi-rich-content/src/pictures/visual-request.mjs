import { cameraGeometry } from "./visual-geometry.mjs";

// Shared with the TUI: no native imports.
export const VISUAL_ERROR = "Visual could not be rendered safely.";
const REQUEST_LIMITS = Object.freeze({ sourceChars: 64_000, inputBytes: 8 * 1024 * 1024, columns: 240, rows: 100 });
const fail = () => {
  throw new Error(VISUAL_ERROR);
};

function validSource(request) {
  if (
    !request ||
    !["mermaid", "image"].includes(request.kind) ||
    typeof request.source !== "string" ||
    !request.source.length
  )
    return false;
  if (request.kind === "mermaid")
    return request.source.length <= REQUEST_LIMITS.sourceChars && Boolean(request.source.trim());
  return (
    request.source.length <= 4 * Math.ceil(REQUEST_LIMITS.inputBytes / 3) + 32 &&
    /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(request.source)
  );
}

const wholeUpTo = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;

/** Known fields only; identical defaults hash identically in the parent cache. */
export function visualRequest(request) {
  if (!validSource(request)) fail();
  const { widthPx, heightPx, columns, rows } = request;
  const zoom = request.zoom ?? 1,
    centerX = request.centerX ?? 0.5,
    centerY = request.centerY ?? 0.5;
  cameraGeometry(1, 1, widthPx, heightPx, zoom, centerX, centerY);
  if (
    !wholeUpTo(columns, REQUEST_LIMITS.columns) ||
    !wholeUpTo(rows, REQUEST_LIMITS.rows) ||
    (request.theme !== undefined && !["light", "dark"].includes(request.theme))
  )
    fail();
  return {
    kind: request.kind,
    source: request.source,
    widthPx,
    heightPx,
    columns,
    rows,
    zoom: Math.max(0.25, Math.min(4096, zoom)),
    centerX: Math.max(0, Math.min(1, centerX)),
    centerY: Math.max(0, Math.min(1, centerY)),
    theme: request.theme ?? "light",
  };
}

// Fit both axes together: one column per pixel, two pixels per row.
export function thumbnailSize(request) {
  const scale = Math.min(
    1,
    64 / request.columns,
    40 / (request.rows * 2),
    request.widthPx / request.columns,
    request.heightPx / (request.rows * 2),
  );
  return {
    widthPx: Math.max(1, Math.floor(request.columns * scale)),
    heightPx: Math.max(1, Math.floor(request.rows * 2 * scale)),
  };
}
