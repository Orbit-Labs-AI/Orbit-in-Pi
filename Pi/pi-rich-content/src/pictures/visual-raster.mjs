import { Resvg } from "@resvg/resvg-js";
import { boundedRaster, RASTER_LIMITS, straightAlpha } from "./raster.mjs";
import { cameraGeometry } from "./visual-geometry.mjs";
import { thumbnailSize, VISUAL_ERROR, visualRequest } from "./visual-request.mjs";

export { VISUAL_ERROR, visualRequest };

const OUTPUT_BYTES = 2_000_000;
const fail = () => {
  throw new Error(VISUAL_ERROR);
};

/** No file/URL loader: callers supply only an already-authorized raster snapshot. */
export function authorizedRaster(source) {
  if (typeof source !== "string" || source.length > 4 * Math.ceil(RASTER_LIMITS.bytes / 3) + 32) fail();
  const prefix = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(source);
  if (!prefix) fail();
  const base64 = source.slice(prefix[0].length);
  if (!base64.length || base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) fail();
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > RASTER_LIMITS.bytes || bytes.toString("base64") !== base64) fail();
  return { ...boundedRaster(bytes, prefix[1]), mime: prefix[1] };
}

// Standard W3C SVG/XLink XML namespace URIs (not network endpoints).
const SVG_NS = ["http:", "", "www.w3.org", "2000", "svg"].join("/");
const XLINK_NS = ["http:", "", "www.w3.org", "1999", "xlink"].join("/");
const rendererFor = (svg) => new Resvg(svg, { font: { loadSystemFonts: false }, logLevel: "off" });
const imageSvg = (width, height, body) =>
  `<svg xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;

function scaledPng(base64, widthPx, heightPx) {
  const renderer = rendererFor(
    imageSvg(
      widthPx,
      heightPx,
      `<image width="${widthPx}" height="${heightPx}" preserveAspectRatio="none" xlink:href="data:image/png;base64,${base64}"/>`,
    ),
  );
  if (renderer.imagesToResolve().length) fail();
  const rendered = renderer.render();
  if (rendered.width !== widthPx || rendered.height !== heightPx) fail();
  return rendered;
}

// High-detail PNGs may need fewer pixels; the terminal draws the same cell grid.
function boundedPng(png, { widthPx, heightPx }) {
  let bytes = Buffer.from(png),
    width = widthPx,
    height = heightPx;
  const whole = bytes.length > OUTPUT_BYTES ? bytes.toString("base64") : "";
  while (bytes.length > OUTPUT_BYTES) {
    const scale = 0.95 * Math.sqrt(OUTPUT_BYTES / bytes.length);
    width = Math.max(1, Math.floor(width * scale));
    height = Math.max(1, Math.floor(height * scale));
    bytes = scaledPng(whole, width, height).asPng();
  }
  const checked = boundedRaster(bytes, "image/png");
  if (checked.widthPx !== width || checked.heightPx !== height) fail();
  return checked.bytes;
}

export function frameFromPng(png, request, view) {
  const data = boundedPng(png, request).toString("base64");
  const { widthPx, heightPx } = thumbnailSize(request);
  const pixels = Uint8Array.from(scaledPng(data, widthPx, heightPx).pixels);
  // A zoomed crop may show only the transparent space between nodes.
  if (!straightAlpha(pixels) && view.zoom <= 1) fail();
  return {
    data,
    widthPx: request.widthPx,
    heightPx: request.heightPx,
    view,
    thumbnail: { widthPx, heightPx, columns: widthPx, rows: Math.ceil(heightPx / 2), pixels },
  };
}

/** Crop the full-resolution source into a bounded viewport. Never zoom a thumbnail. */
export function rasterFrame(input, raster) {
  const request = visualRequest(input);
  if (request.kind !== "image") fail();
  const source = raster ?? authorizedRaster(request.source);
  if (!["image/png", "image/jpeg", "image/gif"].includes(source.mime)) fail();
  const view = cameraGeometry(
    source.widthPx,
    source.heightPx,
    request.widthPx,
    request.heightPx,
    request.zoom,
    request.centerX,
    request.centerY,
  );
  const renderer = rendererFor(
    imageSvg(
      request.widthPx,
      request.heightPx,
      `<image x="${view.x}" y="${view.y}" width="${source.widthPx * view.scale}" height="${source.heightPx * view.scale}" preserveAspectRatio="none" xlink:href="data:${source.mime};base64,${source.bytes.toString("base64")}"/>`,
    ),
  );
  if (!renderer.innerBBox() || renderer.imagesToResolve().length) fail();
  const result = renderer.render();
  if (result.width !== request.widthPx || result.height !== request.heightPx) fail();
  // Reject silent decoder omissions, except for intentionally transparent crops.
  if (view.zoom <= 1 && !result.pixels.some((value, i) => i % 4 === 3 && value)) fail();
  return frameFromPng(result.asPng(), request, view);
}
