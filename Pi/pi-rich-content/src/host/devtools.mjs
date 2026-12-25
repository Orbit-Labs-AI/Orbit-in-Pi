import { DENIED_PERMISSIONS } from "./browser-path.mjs";

/** The viewer and the diagram worker each speak DevTools over a private pipe, never a listening socket. */
export class DevTools {
  #child;
  #input;
  #calls = new Map();
  #listeners = new Map();
  #parts = [];
  #size = 0;
  #lastId = 0;
  #ended = false;
  #timeout;
  #maxBytes;

  constructor(child, { timeoutMs = 10_000, maxBytes } = {}) {
    this.#child = child;
    this.#timeout = timeoutMs;
    this.#maxBytes = maxBytes;
    const [, , , input, output] = child.stdio;
    this.#input = input;
    this.exited = new Promise((resolve) => {
      child.once("exit", resolve);
      child.once("error", resolve);
    });
    input.on("error", () => this.#end());
    output.on("error", () => this.#end());
    output.on("close", () => this.#end());
    output.on("data", (chunk) => this.#read(chunk));
    void this.exited.then(() => this.#end());
  }

  get running() {
    return !this.#ended;
  }

  async denyPermissions(browserContextId) {
    // Chrome rejects descriptors it doesn't know. A page can't ask for those either.
    await Promise.allSettled(
      DENIED_PERMISSIONS.map((permission) =>
        this.call("Browser.setPermission", { browserContextId, permission, setting: "denied" }),
      ),
    );
  }

  async openTarget(options) {
    const { targetId } = await this.call("Target.createTarget", { url: "about:blank", ...options });
    const { sessionId } = await this.call("Target.attachToTarget", { targetId, flatten: true });
    return { targetId, sessionId };
  }

  call(method, params = {}, session, timeoutMs = this.#timeout) {
    if (this.#ended) return Promise.reject(new Error("Chrome has ended."));
    const id = ++this.#lastId;
    const message = JSON.stringify({ id, method, params, sessionId: session }) + "\0";
    if (this.#maxBytes && this.#input.writableLength + Buffer.byteLength(message) > this.#maxBytes)
      return Promise.reject(new Error("DevTools pipe is full."));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(new Error(`${method} did not answer.`));
      }, timeoutMs);
      this.#calls.set(id, { resolve, reject, timer });
      this.#input.write(message);
    });
  }

  listen(session, listener) {
    this.#listeners.set(session, listener);
    return () => {
      if (this.#listeners.get(session) === listener) this.#listeners.delete(session);
    };
  }

  /** Messages end with a zero byte and arrive in pieces. */
  #read(chunk) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      this.#size += part.length;
      if (this.#size > (this.#maxBytes ?? 64 * 1024 * 1024)) {
        this.#child.kill("SIGKILL");
        return this.#end();
      }
      this.#parts.push(part);
      if (end < 0) return;
      const message = (this.#parts.length === 1 ? part : Buffer.concat(this.#parts, this.#size)).toString("utf8");
      this.#parts = [];
      this.#size = 0;
      // Pages decide what much of this says: nothing that goes wrong with it may reach Pi's event loop and end Pi.
      try {
        this.#receive(JSON.parse(message));
      } catch {
        /* That message is lost. */
      }
      start = end + 1;
    }
  }

  #receive(message) {
    if (message.id === undefined) {
      if (message.method) this.#listeners.get(message.sessionId ?? "")?.(message.method, message.params ?? {});
      return;
    }
    const call = this.#calls.get(message.id);
    if (!call) return;
    this.#calls.delete(message.id);
    clearTimeout(call.timer);
    if (message.error) call.reject(new Error(message.error.message ?? "DevTools refused the command."));
    else call.resolve(message.result);
  }

  #end() {
    if (this.#ended) return;
    this.#ended = true;
    // A helper forked during startup can outlive Chrome with both pipe descriptors still open.
    this.#input.destroy();
    this.#child.stdio[4].destroy();
    this.#parts = [];
    this.#size = 0;
    for (const call of this.#calls.values()) {
      clearTimeout(call.timer);
      call.reject(new Error("Chrome has ended."));
    }
    this.#calls.clear();
    const listeners = [...this.#listeners.values()];
    this.#listeners.clear();
    for (const listener of listeners) listener("Browser.ended", {});
  }
}
