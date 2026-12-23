import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { MERMAID_LIMITS, drawDiagram, layoutDiagram, loadMermaid, safeMermaidSource } from "./mermaid-page.mjs";
export { safeMermaidSource };
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "puppeteer-core";
import { ByteCache } from "../files/byte-cache.mjs";
import { DENIED_PERMISSIONS, discoverBrowser } from "../host/browser-path.mjs";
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
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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

/** The pipe transport has no listening socket and never exposes a DevTools URL. */
class ChromePipe {
  onmessage = undefined;
  onclose = undefined;
  closed = false;
  constructor(child) {
    this.input = child.stdio[3];
    this.output = child.stdio[4];
    this.parts = [];
    this.bytes = 0;
    this.output.on("data", (chunk) => {
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(0, start);
        const part = chunk.subarray(start, end < 0 ? chunk.length : end);
        this.bytes += part.length;
        if (this.bytes > BROWSER_LIMITS.pipeBytes) {
          this.close();
          return;
        }
        this.parts.push(part);
        if (end < 0) break;
        const message = Buffer.concat(this.parts, this.bytes).toString("utf8");
        this.parts = [];
        this.bytes = 0;
        this.onmessage?.(message);
        start = end + 1;
      }
    });
    this.input.on("error", () => this.close());
    this.output.on("error", () => this.close());
    this.output.on("close", () => this.close());
  }
  send(message) {
    if (this.closed || this.input.writableLength + Buffer.byteLength(message) + 1 > BROWSER_LIMITS.pipeBytes) fail();
    this.input.write(message + "\0");
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.parts = [];
    this.bytes = 0;
    this.input.destroy();
    this.output.destroy();
    this.onclose?.();
  }
}

/** No --no-sandbox or --disable-setuid-sandbox; every network path resolves nowhere. */
function chromeArguments(profile) {
  return [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-breakpad",
    "--disable-crash-reporter",
    "--metrics-recording-only",
    "--no-pings",
    "--password-store=basic",
    "--use-mock-keychain",
    "--disable-features=MediaRouter,OptimizationHints,Translate",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--proxy-server=direct://",
    "--proxy-bypass-list=*",
    "--js-flags=--max-old-space-size=256",
    "about:blank",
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
      running: Boolean(this.browser),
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
    if (this.browser?.connected) return;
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
    await this.connectBrowser(child);
    await this.openPage();
    await loadMermaid(this.page, this.options.mermaid);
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
    child.on("error", () => {});
    this.exited = new Promise((resolve) => {
      child.once("exit", resolve);
      child.once("error", resolve);
    });
    this.exited.then(() => {
      // Unexpected exits also remove their private profile. Normal close owns
      // the same idempotent cleanup, and a replacement waits for that barrier.
      if (this.child === child && !this.closing) void this.closeBrowser();
    });
    if (!child.pid) fail();
    return child;
  }
  async connectBrowser(child) {
    this.transport = new ChromePipe(child);
    const browser = await connect({
      transport: this.transport,
      protocolTimeout: this.renderMs,
      defaultViewport: { width: 1024, height: 768, deviceScaleFactor: 1 },
    });
    if (this.disposed || this.cancelled) {
      await browser.close().catch(() => {});
      fail();
    }
    this.browser = browser;
    browser.on("disconnected", () => {
      if (this.browser === browser && !this.closing) void this.closeBrowser();
    });
    this.context = await browser.createBrowserContext({ downloadBehavior: { policy: "deny" } });
    await this.denyPermissions();
  }
  async denyPermissions() {
    // A descriptor this Chrome does not know cannot be requested by a page either, so its rejection is ignored.
    await Promise.allSettled(
      DENIED_PERMISSIONS.map((permission) => this.context.setPermission("*", { permission, state: "denied" })),
    );
  }
  async openPage() {
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(this.renderMs);
    this.page.setDefaultNavigationTimeout(this.renderMs);
    await this.page.setRequestInterception(true);
    this.page.on("request", (request) => {
      this.denied++;
      void request.abort("blockedbyclient").catch(() => {});
    });
    this.page.on("dialog", (dialog) => {
      void dialog.dismiss().catch(() => {});
    });
    this.page.on("popup", (popup) => {
      void popup.close().catch(() => {});
    });
    const client = await this.page.createCDPSession();
    await client.send("Network.enable");
    await client.send("Network.setBlockedURLs", { urls: ["*"] });
    await client.send("Page.setDownloadBehavior", { behavior: "deny" });
    await client.detach();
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
      // A parser/layout timeout must not leave script execution running behind
      // another job. Close the browser, not merely the Puppeteer promise.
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
      this.context = undefined;
      if (browser)
        await deadline(
          browser.close().catch(() => {}),
          this.closeMs,
        ).catch(() => {});
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await Promise.race([this.exited, wait(250)]);
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await deadline(this.exited, this.closeMs).catch(() => {});
      }
      this.transport?.close();
      this.transport = undefined;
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
