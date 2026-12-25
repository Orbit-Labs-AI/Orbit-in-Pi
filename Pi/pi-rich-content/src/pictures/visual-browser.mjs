import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { MERMAID_LIMITS, drawDiagram, layoutDiagram, safeMermaidSource } from "./mermaid-page.mjs";
export { safeMermaidSource };
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ByteCache } from "../files/byte-cache.mjs";
import { discoverBrowser, privateChrome } from "../host/browser-path.mjs";
import { DevTools } from "../host/devtools.mjs";
import { DrawingPage } from "./drawing-page.mjs";
import { cameraGeometry } from "./visual-geometry.mjs";
import { authorizedRaster, frameFromPng, visualRequest, VISUAL_ERROR } from "./visual-raster.mjs";

export const BROWSER_LIMITS = Object.freeze({
  launchMs: 10_000,
  renderMs: 15_000,
  closeMs: 1500,
  idleMs: 30_000,
  ...MERMAID_LIMITS,
  layoutEntries: 16,
  layoutBytes: 4_000_000,
  pipeBytes: 32_000_000,
});
const fail = (cause) => {
  throw new Error(VISUAL_ERROR, { cause });
};
const boundedMs = (value, maximum) => (Number.isFinite(value) ? Math.max(1, Math.min(maximum, value)) : maximum);
async function deadline(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(VISUAL_ERROR, { cause: "time" })), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** No --no-sandbox or --disable-setuid-sandbox; every network path resolves nowhere. */
function chromeArguments(profile) {
  return [
    "--headless=new",
    ...privateChrome(profile),
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--proxy-server=direct://",
    "--proxy-bypass-list=*",
    "--js-flags=--max-old-space-size=256",
    "--no-startup-window",
  ];
}

export class VisualBrowser {
  constructor(options = {}) {
    this.options = options;
    this.launchMs = boundedMs(options.launchMs, BROWSER_LIMITS.launchMs);
    this.renderMs = boundedMs(options.renderMs, BROWSER_LIMITS.renderMs);
    this.idleMs = boundedMs(options.idleMs, BROWSER_LIMITS.idleMs);
    this.closeMs = boundedMs(options.closeMs, BROWSER_LIMITS.closeMs);
    this.layouts = new ByteCache(BROWSER_LIMITS.layoutEntries, BROWSER_LIMITS.layoutBytes);
    this.hits = 0;
    this.typesets = 0;
    this.starts = 0;
    this.denied = 0;
    this.busy = false;
    this.disposed = false;
  }
  status() {
    return {
      running: this.browser?.running ?? false,
      busy: this.busy,
      disposed: this.disposed,
      layouts: this.layouts.size,
      layoutBytes: this.layouts.bytes,
      hits: this.hits,
      typesets: this.typesets,
      starts: this.starts,
      denied: this.denied,
      limits: { ...BROWSER_LIMITS },
    };
  }
  async launch() {
    if (this.closing) await this.closing;
    if (this.disposed) fail();
    if (this.browser?.running) return;
    if (this.child) await this.closeBrowser();
    if (this.disposed) fail();
    this.cancelled = false;
    try {
      await deadline(this.start(), this.launchMs);
    } catch {
      this.cancelled = true;
      await this.closeBrowser();
      fail("browser");
    }
  }
  async start() {
    const executable = await discoverBrowser(this.options.executablePath);
    if (this.disposed || this.cancelled) fail();
    const profile = await this.privateProfile();
    const child = this.spawnChrome(executable, profile);
    // The parent must identify the child before any wait for Chrome can hang.
    await this.options.onBrowser?.({ pid: child.pid, profile });
    if (this.disposed || this.cancelled || child.exitCode !== null || child.signalCode !== null) fail();
    const browser = this.browser;
    const page = await DrawingPage.open(browser, () => this.denied++);
    if (browser !== this.browser || this.cancelled || this.disposed) fail();
    this.page = page;
  }
  async privateProfile() {
    const profile = await mkdtemp(join(tmpdir(), "pi-rich-visual-"));
    if (this.disposed || this.cancelled) {
      await rm(profile, { recursive: true, force: true });
      fail();
    }
    this.profile = profile;
    await chmod(profile, 0o700);
    // Another Pi's uninstall leaves the profile alone while this Pi lives (the worker thread shares Pi's process id).
    await writeFile(join(profile, ".owner-pid"), `${process.pid}\n`, { mode: 0o600 });
    if (this.disposed || this.cancelled) fail();
    return profile;
  }
  spawnChrome(executable, profile) {
    // HOME is private too: even browser-owned caches/crash artifacts must not use the user's profile.
    const child = spawn(executable, chromeArguments(profile), {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: profile, TMPDIR: profile, LANG: "en_US.UTF-8" },
    });
    this.child = child;
    this.starts++;
    this.browser = new DevTools(child, { timeoutMs: this.renderMs, maxBytes: BROWSER_LIMITS.pipeBytes });
    this.browser.exited.then(() => {
      // Unexpected exits also remove their private profile. Normal close owns
      // the same idempotent cleanup, and a replacement waits for that barrier.
      if (this.child === child && !this.closing) void this.closeBrowser();
    });
    if (!child.pid) fail();
    return child;
  }
  async render(input) {
    const request = visualRequest(input);
    if (this.busy || this.disposed) fail();
    if (request.kind === "mermaid") safeMermaidSource(request.source);
    this.busy = true;
    clearTimeout(this.idleTimer);
    try {
      return await deadline(
        (async () => {
          await this.launch();
          if (request.kind === "image") return await this.webp(request);
          return await this.diagram(request);
        })(),
        this.renderMs,
      );
    } catch (error) {
      this.cancelled = true;
      // A parser that timed out can still be running. Stop its browser before the next job.
      await this.closeBrowser();
      fail(["browser", "time"].includes(error?.cause) ? error.cause : undefined);
    } finally {
      this.busy = false;
      if (!this.disposed && this.browser) {
        this.idleTimer = setTimeout(() => {
          void this.closeBrowser();
        }, this.idleMs);
        this.idleTimer.unref();
      }
    }
  }
  async layout(request) {
    const key = createHash("sha256")
      .update(request.theme + "\0" + request.source)
      .digest("hex");
    const cached = this.layouts.entry(key);
    if (cached) {
      this.hits++;
      return cached.value;
    }
    this.typesets++;
    const page = this.page;
    await page.ensureMermaid(this.options.mermaid);
    const layout = await layoutDiagram(page, request);
    if (page !== this.page) fail();
    if (this.cancelled || this.disposed) fail();
    if (!layout || typeof layout.svg !== "string") fail();
    this.layouts.set(key, layout, layout.svg.length * 2);
    return layout;
  }
  async diagram(request) {
    const layout = await this.layout(request);
    return drawDiagram(this.page, request, layout);
  }
  async webp(request) {
    const source = authorizedRaster(request.source);
    if (source.mime !== "image/webp") fail();
    const view = cameraGeometry(
      source.widthPx,
      source.heightPx,
      request.widthPx,
      request.heightPx,
      request.zoom,
      request.centerX,
      request.centerY,
    );
    // Blob bytes go directly to the local decoder, not a blob: URL or request.
    const data = await this.page.evaluate(
      async ({ base64, width, height, view }) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }));
        try {
          if (bitmap.width !== width || bitmap.height !== height) throw new Error("Invalid raster.");
          const canvas = document.createElement("canvas");
          canvas.width = view.widthPx;
          canvas.height = view.heightPx;
          canvas.getContext("2d").drawImage(bitmap, view.x, view.y, width * view.scale, height * view.scale);
          return canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
        } finally {
          bitmap.close();
        }
      },
      { base64: source.bytes.toString("base64"), width: source.widthPx, height: source.heightPx, view },
    );
    return frameFromPng(Buffer.from(data, "base64"), request, view);
  }
  closeBrowser() {
    if (this.closing) return this.closing;
    clearTimeout(this.idleTimer);
    const closing = (async () => {
      const browser = this.browser,
        child = this.child,
        profile = this.profile;
      this.browser = undefined;
      this.page = undefined;
      if (browser) {
        // Chrome can reply before it exits, or close the pipe without replying at all.
        if (browser.running) void browser.call("Browser.close", {}, undefined, this.closeMs).catch(() => undefined);
        const exited = (ms) =>
          deadline(browser.exited, ms).then(
            () => true,
            () => false,
          );
        if (!(await exited(this.closeMs))) {
          child.kill("SIGTERM");
          if (!(await exited(250))) {
            child.kill("SIGKILL");
            await exited(this.closeMs);
          }
        }
      }
      this.child = undefined;
      this.profile = undefined;
      if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
      if (child?.pid && (child.exitCode !== null || child.signalCode !== null))
        await this.options.onBrowserClosed?.({ pid: child.pid });
    })();
    this.closing = closing;
    const settled = () => {
      if (this.closing === closing) this.closing = undefined;
    };
    void closing.then(settled, settled);
    return closing;
  }
  async dispose() {
    this.disposed = true;
    this.cancelled = true;
    this.layouts.clear();
    await this.closeBrowser();
  }
}
