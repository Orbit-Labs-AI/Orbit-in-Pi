import type { Chrome, Params } from "./chrome.ts";
import type { PageListeners } from "./page-events.ts";

const EVALUATE_MS = 4000;
/** Our own scripts run in a world of their own, where nothing the page's scripts redefined applies. */
const WORLD = "pi";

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

  private constructor(chrome: Chrome, target: string, session: string) {
    this.#chrome = chrome;
    this.target = target;
    this.#session = session;
  }

  /** A window of its own: a tab behind another one is hidden, and Chrome draws no pictures of it. */
  static async open(chrome: Chrome): Promise<PageSession> {
    const window = { url: "about:blank", newWindow: true };
    const { targetId } = await chrome.call<{ targetId: string }>("Target.createTarget", window);
    const attached = { targetId, flatten: true };
    const { sessionId } = await chrome.call<{ sessionId: string }>("Target.attachToTarget", attached);
    return new PageSession(chrome, targetId, sessionId);
  }

  listenTo(listeners: PageListeners): () => void {
    const known = new Map<string, unknown>(Object.entries(listeners));
    return this.#chrome.listen(this.#session, (method, params) => {
      // SAFETY: Chrome's protocol pairs each method with these parameters.
      (known.get(method) as ((event: Params) => void) | undefined)?.(params);
    });
  }

  get open(): boolean {
    return this.#ended === undefined && this.#chrome.running;
  }

  get waiting(): boolean {
    return this.#waiting !== undefined;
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
