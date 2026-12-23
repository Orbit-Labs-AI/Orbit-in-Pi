import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { ownedFolder } from "../files/temporary.ts";
import { DENIED_PERMISSIONS, discoverBrowser } from "../host/browser-path.mjs";

export type Params = Readonly<Record<string, unknown>>;
type ChromeListener = (method: string, params: Params) => void;

interface LaunchOptions {
  executable?: string;
  scale: number;
  /** The only hosts it can reach: any other name or address leads nowhere, however a page tries. */
  hosts: readonly string[];
}

interface Call {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}
interface Message {
  id?: number;
  method?: string;
  params?: Params;
  result?: unknown;
  error?: { message?: string };
  sessionId?: string;
}

const LAUNCH_MS = 10_000;
const CALL_MS = 10_000;
const CLOSE_MS = 1000;
/** A page's picture is a few megabytes at most; anything larger ends the browser instead of filling memory. */
const MAX_MESSAGE = 64 * 1024 * 1024;
const PROXY_VARIABLES = [
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
];

/** What connects without asking a page's policy: guesses at what it needs next, and WebRTC, which sends to any address. */
const PREFERENCES = {
  net: { network_prediction_options: 2 },
  webrtc: {
    ip_handling_policy: "disable_non_proxied_udp",
    multiple_routes_enabled: false,
    nonproxied_udp_enabled: false,
  },
};

/** The proxies macOS goes through, from the report of scutil; undefined when a script picks one for every address. */
export function proxiesOfMac(report: string): string[] | undefined {
  const value = (key: string): string | undefined => new RegExp(`^\\s*${key} : (.+)$`, "m").exec(report)?.[1]?.trim();
  if (value("ProxyAutoConfigEnable") === "1" || value("ProxyAutoDiscoveryEnable") === "1") return undefined;
  return ["HTTP", "HTTPS", "SOCKS"].flatMap((kind) =>
    value(`${kind}Enable`) === "1" ? (value(`${kind}Proxy`) ?? []) : [],
  );
}

/** The proxies Chrome will use, which it has to reach by itself; undefined when they cannot be known beforehand. */
async function systemProxies(): Promise<readonly string[] | undefined> {
  if (process.platform !== "darwin")
    return PROXY_VARIABLES.flatMap((name) =>
      /no_proxy/i.test(name) ? [] : URL.parse(process.env[name] ?? "")?.hostname || [],
    );
  try {
    return proxiesOfMac((await promisify(execFile)("/usr/sbin/scutil", ["--proxy"], { timeout: 1000 })).stdout);
  } catch {
    return [];
  }
}

/** No --no-sandbox. New windows and DNS prefetching would get around a page's policy, so they are off. */
export function chromeArguments(
  profile: string,
  options: LaunchOptions,
  proxies: readonly string[] | undefined,
): string[] {
  // A proxy resolves names itself, so behind one this rule guards only what goes around it.
  const reachable = proxies && [...options.hosts, ...new Set(proxies)];
  return [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    `--force-device-scale-factor=${options.scale}`,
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
    "--block-new-web-contents",
    "--dns-prefetch-disable",
    ...(reachable
      ? [`--host-resolver-rules=${["MAP * ~NOTFOUND", ...reachable.map((host) => `EXCLUDE ${host}`)].join(" , ")}`]
      : []),
    ...(options.hosts.length ? [] : ["--proxy-server=direct://", "--proxy-bypass-list=*"]),
    "about:blank",
  ];
}

/** Its own home and profile: nothing of the user's browser is read or written. */
function chromeEnvironment(profile: string, { hosts }: LaunchOptions): NodeJS.ProcessEnv {
  const proxies = hosts.length
    ? PROXY_VARIABLES.flatMap((name) => (process.env[name] ? [[name, process.env[name]] as const] : []))
    : [];
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: profile,
    TMPDIR: profile,
    LANG: "en_US.UTF-8",
    ...Object.fromEntries(proxies),
  };
}

/**
 * A private headless Chrome, driven through its own pipe: it opens no port, and it ends by itself when this process
 * does, however that happens.
 */
export class Chrome {
  /** Where pages' downloads arrive, each named by its ID; it goes with the browser. */
  readonly downloads: string;
  readonly #child: ChildProcess;
  readonly #profile: string;
  readonly #input: Writable;
  readonly #calls = new Map<number, Call>();
  readonly #listeners = new Map<string, ChromeListener>();
  readonly #exited: Promise<void>;
  #parts: Buffer[] = [];
  #size = 0;
  #lastId = 0;
  #ended = false;
  #closing: Promise<void> | undefined;

  private constructor(child: ChildProcess, profile: string) {
    this.#child = child;
    this.#profile = profile;
    this.downloads = join(profile, "Saved");
    // SAFETY: stdio 3 and 4 are created as pipes below: Chrome reads commands from 3 and writes answers to 4.
    this.#input = child.stdio[3] as Writable;
    const output = child.stdio[4] as Readable;
    this.#exited = new Promise((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    });
    this.#input.on("error", () => this.#end());
    output.on("error", () => this.#end());
    output.on("data", (chunk: Buffer) => this.#read(chunk));
    void this.#exited.then(() => this.#end());
  }

  static async launch(options: LaunchOptions): Promise<Chrome> {
    const executable = await discoverBrowser(options.executable);
    const profile = await ownedFolder("page");
    await mkdir(join(profile, "Default"));
    await writeFile(join(profile, "Default", "Preferences"), JSON.stringify(PREFERENCES));
    const proxies = options.hosts.length ? await systemProxies() : [];
    const child = spawn(executable, chromeArguments(profile, options, proxies), {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      env: chromeEnvironment(profile, options),
    });
    const chrome = new Chrome(child, profile);
    try {
      await chrome.call("Browser.getVersion", {}, undefined, LAUNCH_MS);
      // A permission this Chrome does not know cannot be asked for by a page either.
      await Promise.allSettled(
        DENIED_PERMISSIONS.map((permission) => chrome.call("Browser.setPermission", { permission, setting: "denied" })),
      );
      return chrome;
    } catch {
      await chrome.close();
      throw new Error("Chrome did not start.");
    }
  }

  get running(): boolean {
    return !this.#ended;
  }

  call<T = unknown>(method: string, params: Params = {}, session?: string, timeoutMs = CALL_MS): Promise<T> {
    if (this.#ended) return Promise.reject(new Error("Chrome has ended."));
    const id = ++this.#lastId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(new Error(`${method} did not answer.`));
      }, timeoutMs);
      this.#calls.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      this.#input.write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
    });
  }

  listen(session: string, listener: ChromeListener): () => void {
    this.#listeners.set(session, listener);
    return () => {
      if (this.#listeners.get(session) === listener) this.#listeners.delete(session);
    };
  }

  close(): Promise<void> {
    this.#closing ??= this.#stop();
    return this.#closing;
  }

  async #stop(): Promise<void> {
    if (!this.#ended) void this.call("Browser.close").catch(() => undefined);
    const timer = setTimeout(() => {
      this.#child.kill("SIGKILL");
    }, CLOSE_MS);
    try {
      if (this.#child.pid !== undefined) await this.#exited;
    } finally {
      clearTimeout(timer);
    }
    this.#end();
    await rm(this.#profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
  }

  /** Messages end with a zero byte and arrive in pieces. */
  #read(chunk: Buffer): void {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      this.#size += part.length;
      if (this.#size > MAX_MESSAGE) {
        this.#child.kill("SIGKILL");
        return;
      }
      this.#parts.push(part);
      if (end < 0) return;
      const message = Buffer.concat(this.#parts, this.#size).toString("utf8");
      this.#parts = [];
      this.#size = 0;
      // Pages decide what much of this says: nothing that goes wrong with it may reach Pi's event loop and end Pi.
      try {
        this.#receive(JSON.parse(message) as Message);
      } catch {
        /* That message is lost. */
      }
      start = end + 1;
    }
  }

  #receive(message: Message): void {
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

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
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
