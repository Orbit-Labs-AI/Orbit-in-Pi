import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { ownedFolder } from "../files/temporary.ts";
import { discoverBrowser, privateChrome } from "../host/browser-path.mjs";
import { DevTools } from "../host/devtools.mjs";
import { whenLeftBehind } from "../host/processes.ts";
export type { Params } from "../host/devtools.mjs";

interface LaunchOptions {
  window?: boolean;
  executable?: string;
  scale: number;
  /** The only hosts it can reach: any other name or address leads nowhere, however a page tries. */
  hosts: readonly string[];
}

const LAUNCH_MS = 10_000;
const CLOSE_MS = 1000;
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
    ...(options.window ? [] : ["--headless=new"]),
    ...privateChrome(profile),
    ...(options.window ? [] : [`--force-device-scale-factor=${options.scale}`]),
    ...(reachable
      ? [`--host-resolver-rules=${["MAP * ~NOTFOUND", ...reachable.map((host) => `EXCLUDE ${host}`)].join(" , ")}`]
      : []),
    ...(options.hosts.length ? [] : ["--proxy-server=direct://", "--proxy-bypass-list=*"]),
    "--no-startup-window",
  ];
}

/** Its own home and profile: nothing of the user's browser is read or written. */
function chromeEnvironment(profile: string, { hosts, window }: LaunchOptions): NodeJS.ProcessEnv {
  const proxies = hosts.length
    ? PROXY_VARIABLES.flatMap((name) => (process.env[name] ? [[name, process.env[name]] as const] : []))
    : [];
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: profile,
    TMPDIR: profile,
    LANG: "en_US.UTF-8",
    ...(window && process.platform === "linux"
      ? {
          DISPLAY: process.env.DISPLAY,
          WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
          XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
          XAUTHORITY: process.env.XAUTHORITY,
        }
      : {}),
    ...Object.fromEntries(proxies),
  };
}

/**
 * A private Chrome, driven through its own pipe: it opens no port, and it ends by itself when this process
 * does, however that happens.
 */
export class Chrome extends DevTools {
  /** Where pages' downloads arrive, each named by its ID; it goes with the browser. */
  readonly downloads: string;
  readonly #kill: () => boolean;
  readonly #profile: string;
  #closing: Promise<void> | undefined;

  private constructor(child: ChildProcess, profile: string) {
    super(child);
    this.#kill = () => child.kill("SIGKILL");
    whenLeftBehind(child, this.#kill);
    this.#profile = profile;
    this.downloads = join(profile, "Saved");
  }

  static async launch(options: LaunchOptions, spawned?: () => void): Promise<Chrome> {
    const [executable, proxies] = await Promise.all([
      discoverBrowser(options.executable),
      options.hosts.length ? systemProxies() : [],
    ]);
    const profile = await ownedFolder("page");
    await mkdir(join(profile, "Default"));
    await writeFile(join(profile, "Default", "Preferences"), JSON.stringify(PREFERENCES));
    const child = spawn(executable, chromeArguments(profile, options, proxies), {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      env: chromeEnvironment(profile, options),
    });
    const chrome = new Chrome(child, profile);
    spawned?.();
    try {
      await chrome.call("Browser.getVersion", {}, undefined, LAUNCH_MS);
      await chrome.denyPermissions();
      return chrome;
    } catch {
      await chrome.close();
      throw new Error("Chrome did not start.");
    }
  }

  close(): Promise<void> {
    this.#closing ??= this.#stop();
    return this.#closing;
  }

  async #stop(): Promise<void> {
    if (this.running) void this.call("Browser.close").catch(() => undefined);
    const timer = setTimeout(this.#kill, CLOSE_MS);
    try {
      await this.exited;
    } finally {
      clearTimeout(timer);
    }
    await rm(this.#profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
  }
}
