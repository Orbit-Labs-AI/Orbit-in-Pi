import { fileType } from "../files/types.ts";
import type { Chrome, Params } from "./chrome.ts";
import type { PageListeners } from "./page-events.ts";
import { DRAWN, EXTENT } from "./page-script.ts";
import { topOfPng } from "./png.ts";

/** A page that does not answer for this long is stuck in a script. */
export const HANG_MS = 5000;
const EVALUATE_MS = 4000;
const READER_MS = 20_000;
const PICTURE_MS = 4000;
const MIN_PICTURE = 120;
/** Whether a command failed because the page never got to it. */
export const unanswered = (error: unknown): boolean => /did not answer/.test(String(error));
/** Our own scripts run in a world of their own, where nothing the page's scripts redefined applies. */
const WORLD = "pi";

export interface PageScripts {
  install(binding: string, script: string): Promise<void>;
  run<T>(expression: string): Promise<T>;
}

/**
 * The DevTools commands for one page. While the page waits for an answer to its `confirm()` it does nothing else:
 * commands wait with it, and those whose result somebody waits for fail at once.
 */
export class PageSession {
  readonly target: string;
  readonly #chrome: Chrome;
  readonly #session: string;
  #waiting: { readonly over: Promise<void>; readonly end: () => void } | undefined;
  #ended: string | undefined;
  #loading: ((loaded: boolean) => void) | undefined;
  #drawn: Promise<unknown> | undefined;

  private constructor(chrome: Chrome, target: string, session: string) {
    this.#chrome = chrome;
    this.target = target;
    this.#session = session;
  }

  /** A window of its own: a tab behind another one is hidden, and Chrome draws no pictures of it. */
  static async open(chrome: Chrome): Promise<PageSession> {
    const { targetId, sessionId } = await chrome.openTarget({ newWindow: true });
    return new PageSession(chrome, targetId, sessionId);
  }

  listenTo(listeners: PageListeners): () => void {
    const known = new Map<string, unknown>(Object.entries(listeners));
    const unlisten = this.#chrome.listen(this.#session, (method, params) => {
      if (method === "Inspector.detached") {
        this.end("The window was closed.");
        unlisten();
      }
      // SAFETY: Chrome's protocol pairs each method with these parameters.
      (known.get(method) as ((event: Params) => void) | undefined)?.(params);
    });
    return unlisten;
  }

  get open(): boolean {
    return this.#ended === undefined && this.#chrome.running;
  }

  get waiting(): boolean {
    return this.#waiting !== undefined;
  }

  /** frameStoppedLoading also comes for a page interrupted by a blocked navigation. */
  loaded(): void {
    this.#loading?.(true);
  }

  async navigate(url: string, timeout: number, probeAfter: number, responds: () => Promise<boolean>): Promise<boolean> {
    const { promise, resolve, reject } = Promise.withResolvers<boolean>();
    let probe: ReturnType<typeof setTimeout> | undefined;
    this.#loading = resolve;
    this.#drawn = undefined;
    const timer = setTimeout(() => resolve(false), timeout);
    try {
      await this.call("Page.navigate", { url });
      // A probe sent immediately can beat the first script to the renderer. Probe only a still-loading document.
      probe = setTimeout(() => {
        void responds().then((alive) => {
          if (!alive) resolve(false);
        }, reject);
      }, probeAfter);
      return await promise;
    } finally {
      clearTimeout(probe);
      clearTimeout(timer);
      if (this.#loading === resolve) this.#loading = undefined;
    }
  }

  /** Reports share a completed paint until the next navigation. A missed deadline is not a completed paint. */
  async drawn(reader: boolean): Promise<void> {
    const drawn = (this.#drawn ??= reader
      ? this.evaluate("globalThis.documentReady", READER_MS)
      : this.evaluate(DRAWN));
    await drawn.catch(() => {
      if (this.#drawn === drawn) this.#drawn = undefined;
    });
  }

  async picture(width: number, height: number, scale: number): Promise<string> {
    const end = await this.inspect<number>(EXTENT).catch(() => 0);
    const shot = {
      format: "png",
      captureBeyondViewport: false,
      // Always the whole view: capturing a part would leave the pictures that show() sends stretched to that part.
      clip: { x: 0, y: 0, width, height, scale: 1 / scale },
    };
    const { data } = await this.ask<{ data: string }>("Page.captureScreenshot", shot, PICTURE_MS);
    return end > 0 ? topOfPng(data, Math.max(MIN_PICTURE, Math.ceil(end))) : data;
  }

  wait(): void {
    this.resume();
    let end = (): void => undefined;
    const over = new Promise<void>((resolve) => {
      end = resolve;
    });
    this.#waiting = { over, end };
  }

  resume(): void {
    this.#waiting?.end();
    this.#waiting = undefined;
  }

  /** No command reaches the page any more; `reason` is what those get to hear. */
  end(reason: string): void {
    this.#ended ??= reason;
    this.#loading?.(false);
    this.resume();
  }

  /** Closes the page's window, which also ends a script that never returns. */
  async closeWindow(): Promise<void> {
    if (this.#chrome.running)
      await this.#chrome.call("Target.closeTarget", { targetId: this.target }).catch(() => undefined);
  }

  async call<T = unknown>(method: string, params: Params = {}, timeoutMs?: number): Promise<T> {
    while (this.#waiting) await this.#waiting.over;
    return this.callNow<T>(method, params, timeoutMs);
  }

  /** For the answer itself, which the page waits for. */
  async callNow<T = unknown>(method: string, params: Params = {}, timeoutMs?: number): Promise<T> {
    if (this.#ended !== undefined) throw new Error(this.#ended);
    return this.#chrome.call<T>(method, params, this.#session, timeoutMs);
  }

  async evaluate<T>(expression: string, timeoutMs = EVALUATE_MS, contextId?: number): Promise<T> {
    const { result, exceptionDetails } = await this.ask<{ result: { value: T }; exceptionDetails?: { text?: string } }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true, contextId },
      timeoutMs,
    );
    if (exceptionDetails) throw new Error(exceptionDetails.text ?? "The page refused.");
    return result.value;
  }

  /** The reply bar and the reading position belong to the top frame, isolated from an HTML or SVG file's scripts. */
  scripts(file: string): PageScripts {
    const reader = fileType(file)?.reader;
    const isolated = reader === "web" || reader === "drawing";
    return {
      install: async (binding, script) => {
        const source = `if (top === globalThis) {
          const post = globalThis.${binding};
          delete globalThis.${binding};
          ${script}
        }`;
        await Promise.all([
          this.call("Runtime.addBinding", { name: binding, ...(isolated ? { executionContextName: WORLD } : {}) }),
          this.call("Page.addScriptToEvaluateOnNewDocument", { source, ...(isolated ? { worldName: WORLD } : {}) }),
        ]);
      },
      run: <T>(expression: string) => (isolated ? this.inspect<T>(expression) : this.evaluate<T>(expression)),
    };
  }

  async inspect<T>(expression: string, timeoutMs?: number): Promise<T> {
    const world = { frameId: this.target, worldName: WORLD };
    const { executionContextId } = await this.ask<{ executionContextId: number }>(
      "Page.createIsolatedWorld",
      world,
      timeoutMs,
    );
    return this.evaluate<T>(expression, timeoutMs, executionContextId);
  }

  ask<T>(method: string, params: Params, timeoutMs?: number): Promise<T> {
    return this.#waiting
      ? Promise.reject(new Error("The page waits for an answer."))
      : this.callNow<T>(method, params, timeoutMs);
  }
}
