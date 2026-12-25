import { parentPort } from "node:worker_threads";
import { Resvg } from "@resvg/resvg-js";
import { boundedRaster, RASTER_LIMITS, straightAlpha } from "./raster.mjs";
import { answer, isBatch } from "./worker-messages.mjs";

const MAX_BYTES = RASTER_LIMITS.bytes;
const MAX_BASE64 = 4 * Math.ceil(MAX_BYTES / 3);
const fail = () => {
  throw new Error("Image cannot be thumbnailed.");
};

function validRequest({ base64, columns, cellAspect }) {
  return (
    typeof base64 === "string" &&
    base64.length >= 4 &&
    base64.length <= MAX_BASE64 &&
    base64.length % 4 === 0 &&
    !/[^A-Za-z0-9+/=]/.test(base64) &&
    Number.isInteger(columns) &&
    columns >= 1 &&
    columns <= 64 &&
    Number.isFinite(cellAspect) &&
    cellAspect > 0
  );
}

// A terminal cell is two samples high. Never enlarge a source on either axis.
function outputSize(source, columns, cellAspect) {
  const scale = Math.min(1, columns / source.widthPx, 1 / cellAspect, 40 / source.heightPx / cellAspect);
  return {
    widthPx: Math.max(1, Math.min(columns, source.widthPx, Math.round(source.widthPx * scale))),
    heightPx: Math.max(1, Math.min(40, source.heightPx, Math.round(source.heightPx * scale * cellAspect))),
  };
}

function thumbnail(request) {
  const { base64, mime, columns, cellAspect, widthPx: expectedWidth, heightPx: expectedHeight } = request;
  if (!validRequest(request)) fail();
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > MAX_BYTES || bytes.toString("base64") !== base64) fail();
  const source = boundedRaster(bytes, mime);
  if (source.widthPx !== expectedWidth || source.heightPx !== expectedHeight) fail();
  const { widthPx, heightPx } = outputSize(source, columns, cellAspect);
  const svgNs = ["http:", "", "www.w3.org", "2000", "svg"].join("/");
  const xlinkNs = ["http:", "", "www.w3.org", "1999", "xlink"].join("/");
  const svg = `<svg xmlns="${svgNs}" xmlns:xlink="${xlinkNs}" width="${widthPx}" height="${heightPx}"><image width="${widthPx}" height="${heightPx}" preserveAspectRatio="none" xlink:href="data:${mime};base64,${source.bytes.toString("base64")}"/></svg>`;
  const renderer = new Resvg(svg, { font: { loadSystemFonts: false }, logLevel: "off" });
  if (!renderer.innerBBox() || renderer.imagesToResolve().length) fail();
  const rendered = renderer.render();
  if (rendered.width !== widthPx || rendered.height !== heightPx) fail();
  const pixels = Uint8Array.from(rendered.pixels);
  if (pixels.length !== widthPx * heightPx * 4) fail();
  // resvg silently omits some unsupported rasters. Keep the reference instead.
  if (!straightAlpha(pixels)) fail();
  return { columns: widthPx, rows: Math.ceil(heightPx / 2), widthPx, heightPx, pixels };
}

parentPort?.on("message", (message) => {
  if (!isBatch(message) || message.requests.length !== 1) return;
  const {
    id,
    requests: [request],
  } = message;
  try {
    const result = thumbnail(request);
    parentPort.postMessage(answer(id, 0, [{ result }]), [result.pixels.buffer]);
  } catch {
    // Never forward decoder diagnostics, source bytes, paths, or URLs.
    parentPort.postMessage(answer(id, 0, [{}]));
  }
});
