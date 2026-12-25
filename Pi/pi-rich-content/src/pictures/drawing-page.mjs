import { randomBytes } from "node:crypto";
import { loadMermaid } from "./mermaid-page.mjs";
import { VISUAL_ERROR } from "./visual-raster.mjs";

/** One offline document for Mermaid and the WebP decoder. The browser process belongs to VisualBrowser. */
export class DrawingPage {
  #browser;
  #session;
  #target;
  #world;
  #nonce;

  constructor(browser, { targetId, sessionId }) {
    this.#browser = browser;
    this.#session = sessionId;
    this.#target = targetId;
  }

  static async open(browser, onDenied) {
    const { browserContextId } = await browser.call("Target.createBrowserContext", { disposeOnDetach: true });
    await Promise.all([
      browser.denyPermissions(browserContextId),
      browser.call("Browser.setDownloadBehavior", { browserContextId, behavior: "deny" }),
    ]);
    const target = await browser.openTarget({ browserContextId });
    const page = new DrawingPage(browser, target);
    browser.listen(target.sessionId, (method, params) => {
      if (method === "Fetch.requestPaused") {
        onDenied();
        void page
          .call("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" })
          .catch(() => {});
      }
      if (method === "Page.javascriptDialogOpening")
        void page.call("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
    });
    await Promise.all([
      page.call("Page.enable"),
      page.call("Fetch.enable"),
      page.call("Network.enable"),
      page.call("Network.setBlockedURLs", { urls: ["*"] }),
      page.call("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } }),
    ]);
    await page.prepare();
    return page;
  }

  call(method, params) {
    return this.#browser.call(method, params, this.#session);
  }

  async prepare() {
    this.#nonce = randomBytes(24).toString("base64");
    const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${this.#nonce}'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'"><style>html,body{margin:0;overflow:hidden;background:transparent}*{animation:none!important;transition:none!important}#stage{width:1024px;height:768px;overflow:hidden}#stage>div>svg{max-width:1024px!important;max-height:768px!important}</style></head><body><div id="stage"></div></body></html>`;
    await this.call("Page.setDocumentContent", { frameId: this.#target, html });
    const { result } = await this.call("Runtime.evaluate", { expression: "globalThis" });
    this.#world = result.objectId;
  }

  async ensureMermaid(path) {
    if (!this.#nonce) return;
    await loadMermaid(this, path, this.#nonce);
    this.#nonce = undefined;
  }

  setViewport(size) {
    return this.call("Emulation.setDeviceMetricsOverride", { mobile: false, ...size });
  }

  /** Only our own functions are code. Text from a diagram or picture is a separate argument, never interpolated. */
  async evaluate(fn, data) {
    const { result, exceptionDetails } = await this.call("Runtime.callFunctionOn", {
      objectId: this.#world,
      functionDeclaration: fn.toString(),
      arguments: data === undefined ? [] : [{ value: data }],
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(VISUAL_ERROR);
    return result.value;
  }
}
