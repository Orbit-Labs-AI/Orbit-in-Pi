import { Resvg } from "@resvg/resvg-js";
import { boundedRaster, PHOTO_LIMITS } from "./raster.mjs";

// resvg resolves this fixed name from a buffer, not a URL, a path or an embedded base64 copy.
const picture = "https://photo.invalid/frame";

function transform(turn, w, h) {
  switch (turn) {
    case 2:
      return [-1, 0, 0, 1, w, 0];
    case 3:
      return [-1, 0, 0, -1, w, h];
    case 4:
      return [1, 0, 0, -1, 0, h];
    case 5:
      return [0, 1, 1, 0, 0, 0];
    case 6:
      return [0, 1, -1, 0, h, 0];
    case 7:
      return [0, -1, -1, 0, h, w];
    case 8:
      return [0, -1, 1, 0, 0, w];
    default:
      return [1, 0, 0, 1, 0, 0];
  }
}

async function read(mime) {
  const parts = [];
  let length = 0;
  for await (const part of process.stdin) {
    length += part.length;
    if (length > PHOTO_LIMITS.bytes) throw new Error("Photo is too large.");
    parts.push(part);
  }
  const source = boundedRaster(Buffer.concat(parts, length), mime, PHOTO_LIMITS);
  const { widthPx: w, heightPx: h, turn } = source;
  if (mime === "image/webp") {
    const { PhotonImage } = await import("@silvia-odwyer/photon-node");
    const image = PhotonImage.new_from_byteslice(source.bytes);
    try {
      source.bytes = Buffer.from(image.get_bytes());
    } finally {
      image.free();
    }
  }
  return {
    bytes: source.bytes,
    w,
    h,
    matrix: transform(turn, w, h).join(" "),
    width: turn >= 5 ? h : w,
    height: turn >= 5 ? w : h,
  };
}

function render(image, box, width, height) {
  const { x, y, width: sw, height: sh } = box ?? { ...image, x: 0, y: 0 };
  const scale = Math.min(1, width / sw, height / sh);
  const w = Math.max(1, Math.round(sw * scale)),
    h = Math.max(1, Math.round(sh * scale));
  if (w > 4096 || h > 4096 || w * h > 4_000_000) throw new Error("Invalid photo viewport.");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="${x} ${y} ${sw} ${sh}" preserveAspectRatio="none">
    <image transform="matrix(${image.matrix})" width="${image.w}" height="${image.h}" xlink:href="${picture}"/>
  </svg>`;
  const renderer = new Resvg(svg, { font: { loadSystemFonts: false }, logLevel: "off" });
  renderer.resolveImage(picture, image.bytes);
  if (!renderer.innerBBox()) throw new Error("Invalid photo.");
  const png = renderer.render().asPng();
  return { png, width: w, height: h, naturalWidth: image.width, naturalHeight: image.height };
}

let original;
process.on("message", async ({ mime, box, width, height }) => {
  try {
    original ??= await read(mime);
    process.send(render(original, box, width, height));
  } catch {
    process.exit(1);
  }
});
