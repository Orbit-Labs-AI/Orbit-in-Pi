import { join } from "node:path";
// Synthetic, local-only streaming pipeline benchmark; no model or real TTY.
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { host, hostPackageDir } from "../../../scripts/pi/host.mjs";
import { installAdapter } from "../src/markdown/adapter.ts";
import { MathCache } from "../src/pictures/math-cache.ts";

const sdk = await import(pathToFileURL(host().sdkEntry));
const tui = await import(pathToFileURL(join(hostPackageDir("@earendil-works/pi-tui"), "dist", "index.js")));
sdk.initTheme("dark", false);
tui.setCapabilities({ images: "kitty", hyperlinks: true, trueColor: true });
tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
let adapter, component, timer, started, resolveReady;
const cache = new MathCache(() => {
  if (timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    adapter.invalidate();
    component.invalidate();
    const lines = component.render(80);
    if (lines.some((line) => line.includes("\u{10eeee}"))) resolveReady?.(performance.now() - started);
  }, 32);
});
adapter = installAdapter(tui, sdk.VERSION, {
  enabled: () => true,
  images: () => true,
  placeholders: () => true,
  foreground: () => "#dddddd",
  math: (request) => cache.get(request),
  sequence() {},
  warn: () => {
    throw new Error("Unexpected fallback");
  },
});
component = new sdk.AssistantMessageComponent(undefined, false, sdk.getMarkdownTheme(), "Thinking", 1, [
  (source, context) => adapter.transform(source, context),
]);
const samples = [];
let ticks = 0;
const heartbeat = setInterval(() => ticks++, 2);
try {
  for (let i = 0; i < 21; i++) {
    const text = `Still streaming.\n\n$$\\int_0^1 x^{${i + 2}}\\,dx = \\frac{1}{${i + 3}}$$\n\nMore prose follows.`;
    const sample = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Raster deadline exceeded")), 5000);
      resolveReady = (ms) => {
        clearTimeout(deadline);
        resolve(ms);
      };
      started = performance.now();
      component.updateContent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, true);
      component.render(80);
    });
    samples.push(sample);
  }
  const sorted = samples.slice(1).sort((a, b) => a - b);
  const rounded = (number) => Math.round(number * 10) / 10;
  console.log(
    JSON.stringify(
      {
        coldClosedFormulaToPlaceholderMs: rounded(samples[0]),
        warmSamples: sorted.length,
        warmMedianMs: rounded(sorted[Math.floor(sorted.length / 2)]),
        warmP95Ms: rounded(sorted[Math.ceil(sorted.length * 0.95) - 1]),
        mainThreadHeartbeatTicks: ticks,
        repaintCoalescingMs: 32,
        includes: "real assistant streaming component, worker and coalesced repaint; excludes terminal transport/GPU",
      },
      null,
      2,
    ),
  );
} finally {
  clearInterval(heartbeat);
  clearTimeout(timer);
  adapter.dispose();
  cache.dispose();
}
