import { parentPort, workerData } from "node:worker_threads";
import { VisualBrowser } from "./visual-browser.mjs";
import { authorizedRaster, rasterFrame, visualRequest } from "./visual-raster.mjs";
import { answer, isBatch } from "./worker-messages.mjs";

// The parent alone owns the queue and watchdog.
let active = false;
let stopping = false;
let ownership;
const browser = new VisualBrowser({
  mermaid: workerData?.mermaid,
  onBrowser: (owner) =>
    new Promise((resolve, reject) => {
      ownership = { pid: owner.pid, resolve, reject };
      parentPort?.postMessage({ type: "browser-started", ...owner });
    }),
  onBrowserClosed: ({ pid }) => {
    if (ownership?.pid === pid) {
      ownership.reject(new Error("Browser stopped."));
      ownership = undefined;
    }
    parentPort?.postMessage({ type: "browser-stopped", pid });
  },
});

async function shutdown() {
  if (stopping) return;
  stopping = true;
  ownership?.reject(new Error("Visual renderer stopped."));
  ownership = undefined;
  await browser.dispose();
  // The parent may terminate this thread ONLY after this browser-close barrier,
  // or after its independently verified PID watchdog has killed this browser.
  parentPort?.postMessage({ type: "shutdown" });
  parentPort?.close();
}

parentPort?.on("message", async (message) => {
  if (message?.type === "browser-owned" && ownership?.pid === message.pid) {
    const pending = ownership;
    ownership = undefined;
    if (message.ok) pending.resolve();
    else pending.reject(new Error("Browser ownership unavailable."));
    return;
  }
  if (message?.type === "shutdown") {
    await shutdown();
    return;
  }
  if (!isBatch(message) || message.requests.length !== 1 || stopping || active) return;
  active = true;
  let frame, problem;
  try {
    const request = visualRequest(message.requests[0]);
    if (request.kind === "image") {
      const raster = authorizedRaster(request.source);
      frame = raster.mime === "image/webp" ? await browser.render(request) : rasterFrame(request, raster);
    } else frame = await browser.render(request);
  } catch (error) {
    // Source, paths and decoder/browser diagnostics never leave the worker, only the kind of the problem.
    problem = error?.cause;
  } finally {
    active = false;
    if (!stopping)
      parentPort?.postMessage(
        answer(message.id, 0, [{ result: frame, problem }]),
        frame ? [frame.thumbnail.pixels.buffer] : [],
      );
  }
});
parentPort?.on("close", () => {
  void shutdown();
});
