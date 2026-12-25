import { promisify } from "node:util";
import { parentPort } from "node:worker_threads";
import { deflate } from "node:zlib";
import { renderAsync } from "@resvg/resvg-js";
import { typeset, typesetCells } from "./math-typeset.mjs";
import { straightAlpha } from "./raster.mjs";
import { answer, isBatch } from "./worker-messages.mjs";

const compress = promisify(deflate);
const REPLY_BYTES = 2_666_668;
const PARALLEL = 4;

// Kitty accepts compressed straight RGBA. Hand the parent only the exact compressed bytes, not zlib's slab.
async function rasterize(svg, options) {
  const bitmap = await renderAsync(svg, options);
  const pixels = bitmap.pixels;
  straightAlpha(pixels);
  const data = await compress(pixels, { level: 3 });
  if (data.byteLength > 2_000_000) throw new Error("Typeset formula exceeds the image limit.");
  return Uint8Array.from(data);
}

async function draw(request) {
  try {
    if (!request?.cells) return { result: typeset(request) };
    const image = typesetCells({ ...request, ...request.cells, rasterize });
    return { result: { ...image, data: await image.data } };
  } catch {
    // Never copy formula content into diagnostics, logs, or session entries.
    return {};
  }
}

parentPort.on("message", async (message) => {
  if (!isBatch(message)) return;
  const { id, requests } = message;
  let offset = 0,
    bytes = 0,
    replies = [],
    buffers = [];
  const send = () => {
    parentPort.postMessage(answer(id, offset, replies), buffers);
    offset += replies.length;
    bytes = 0;
    replies = [];
    buffers = [];
  };
  const running = requests.slice(0, PARALLEL).map(draw);
  for (let i = PARALLEL; running.length; i++) {
    const reply = await running.shift();
    if (i < requests.length) running.push(draw(requests[i]));
    const data = reply.result?.data;
    const size = data?.length ?? 0;
    if (bytes + size > REPLY_BYTES) send();
    if (data instanceof Uint8Array) buffers.push(data.buffer);
    replies.push(reply);
    bytes += size;
  }
  send();
});
