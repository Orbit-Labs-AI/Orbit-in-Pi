import { calculate } from "./formulas.mjs";

self.addEventListener("message", async ({ data }) => {
  try {
    const done = await calculate(new Uint8Array(data), () => import("../xlcalc/xlcalc.mjs"));
    self.postMessage(done, done ? [done.bytes.buffer] : []);
  } catch (error) {
    self.postMessage({ failed: String(error?.message ?? error) });
  }
});
