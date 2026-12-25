import { createHash } from "node:crypto";
import { join } from "node:path";
import { JobQueue } from "../kit/process-state.ts";
import { Chrome } from "./chrome.ts";
import { Downloads, downloadFolder } from "./downloads.ts";
import { PageSession } from "./page-session.ts";
import type { FilePage, PageEvents } from "./page.ts";
import { pageHosts } from "./policy.ts";

interface PageBrowserOptions {
  executable(): string | undefined;
  online(): boolean;
  scale(): number;
  appearance(): "dark" | "light";
  readonly stateFolder: string;
  readonly downloadFolder?: string;
  events(file: string): PageEvents;
  saved(file: string, path: string | undefined): void;
  readonly idleMs?: number;
  readonly window?: boolean;
}

const MAX_PAGES = 4;
/** An unused browser ends after this long; its pages load again when they are opened. */
export const IDLE_MS = 10 * 60_000;

interface Running {
  readonly chrome: Chrome;
  first?: PageSession;
  readonly scale: number;
  readonly online: boolean;
}

/** The private Chrome behind all pages of a session: started for the first page, ended when none is used. */
export class PageBrowser {
  readonly #options: PageBrowserOptions;
  readonly #downloads: Downloads;
  #running: Running | undefined;
  /** Starting, replacing and ending the browser, and opening windows in it: two pages may be asked for at once. */
  readonly #jobs = new JobQueue();
  /** One page per file, the one used last at the end. A closed one stays until its file is asked for again. */
  readonly #pages = new Map<string, Promise<FilePage>>();
  /** The pages of the running browser. One that is still opening is not among them: it may be waiting for that browser. */
  readonly #open = new Set<FilePage>();
  readonly #inUse = new Set<string>();
  #idle: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor(options: PageBrowserOptions) {
    this.#options = options;
    this.#downloads = new Downloads({
      folder: options.downloadFolder ?? downloadFolder(),
      asker: (frameId) => [...this.#open].find((page) => this.#inUse.has(page.file) && page.ownsFrame(frameId)),
      saved: options.saved,
    });
  }

  /**
   * The page of a file: the one that is open, with what the user did in it, or a new one that is not loaded yet if there
   * is none or it hangs. One that got stuck while it loaded comes back as it is until its file changes, or with `retry`.
   */
  page(file: string, retry = false): Promise<FilePage> {
    if (this.#disposed) return Promise.reject(new Error("The session has ended."));
    // In the map before anything is awaited: the viewer and the tool ask for a new artifact at the same moment.
    clearTimeout(this.#idle);
    const page = this.#find(file, this.#pages.get(file), retry).finally(() => this.#rest());
    this.#pages.delete(file);
    this.#pages.set(file, page);
    page.catch(() => {
      if (this.#pages.get(file) === page) this.#pages.delete(file);
    });
    this.#evict();
    return page;
  }

  /** Let Chrome start before parsing the terminal and reader modules. Do not wait for its first reply. */
  warm(): Promise<void> {
    if (this.#disposed || this.#running) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const started = this.#jobs.run(() => this.#browser(false, resolve)).finally(resolve);
    // If startup fails, the actual open still owns the diagnostic.
    void Promise.allSettled([started, promise.then(() => import("./page.ts"))]).then(() => this.#rest());
    return promise;
  }

  /** A stage keeps its page, even while hidden. Reports may evict other pages but not the user's form. */
  use(file: string, used: boolean): void {
    if (used) this.#inUse.add(file);
    else this.#inUse.delete(file);
    this.#rest();
  }

  async refreshAppearance(): Promise<void> {
    const value = this.#options.appearance();
    await Promise.allSettled([...this.#open].map((page) => page.appearance(value)));
  }

  /** Another passage waits at the prompt, or one is gone from there. */
  async refreshMarks(): Promise<void> {
    await Promise.allSettled([...this.#open].map((page) => page.refreshMarks()));
  }

  release(): Promise<void> {
    this.#pages.clear();
    return this.#jobs.run(() => this.#stop());
  }

  dispose(): Promise<void> {
    this.#disposed = true;
    return this.release();
  }

  async #find(file: string, known: Promise<FilePage> | undefined, retry: boolean): Promise<FilePage> {
    const open = await known?.catch(() => undefined);
    if (open?.stuck && !retry && !(await open.stale())) return open;
    return this.#jobs.run(async () => {
      const [running, { FilePage }] = await Promise.all([this.#browser(retry), import("./page.ts")]);
      if (open && !open.closed && (await open.responds())) return open;
      if (open) this.#open.delete(open);
      const { appearance, events, stateFolder } = this.#options;
      const id = createHash("sha256").update(file).digest("hex").slice(0, 32);
      const session = running.first ?? (await PageSession.open(running.chrome));
      delete running.first;
      const page = await FilePage.open(session, file, {
        online: running.online,
        scale: running.scale,
        appearance: appearance(),
        stateFile: join(stateFolder, `${id}.json`),
        events: events(file),
        window: this.#options.window === true,
      });
      this.#open.add(page);
      return page;
    });
  }

  /**
   * Chrome draws at one scale and one network policy for its whole life, so another font size or display starts a new one.
   * That loads every page again, so while the user has done something in one it waits until they reload a page.
   */
  async #browser(reload: boolean, spawned?: () => void): Promise<Running> {
    if (this.#disposed) throw new Error("The session has ended.");
    const current = this.#running;
    const scale = this.#options.scale();
    const online = this.#options.online();
    const keep = !reload && [...this.#open].some((page) => page.inUse);
    if (current?.chrome.running && current.online === online && (keep || current.scale === scale)) return current;
    await this.#stop();
    const chrome = await Chrome.launch(
      {
        window: this.#options.window === true,
        executable: this.#options.executable(),
        scale,
        hosts: pageHosts(online),
      },
      spawned,
    );
    this.#running = { chrome, scale, online };
    if (this.#disposed) throw new Error("The session has ended.");
    await this.#downloads.follow(chrome);
    // A confirmed tool call can prepare its blank renderer while the model writes, but never show an empty window.
    if (spawned && !this.#options.window && !this.#disposed) this.#running.first = await PageSession.open(chrome);
    return this.#running;
  }

  #evict(): void {
    for (const [file, page] of this.#pages) {
      if (this.#pages.size <= MAX_PAGES) return;
      if (this.#inUse.has(file)) continue;
      this.#pages.delete(file);
      void page
        .then((open) => {
          this.#open.delete(open);
          return open.close();
        })
        .catch(() => undefined);
    }
  }

  #rest(): void {
    clearTimeout(this.#idle);
    if (this.#inUse.size || this.#disposed) return;
    this.#idle = setTimeout(() => {
      void this.#jobs.run(() => (this.#inUse.size ? undefined : this.#stop()));
    }, this.#options.idleMs ?? IDLE_MS).unref();
  }

  async #stop(): Promise<void> {
    clearTimeout(this.#idle);
    const running = this.#running;
    const pages = [...this.#open];
    this.#running = undefined;
    this.#open.clear();
    await Promise.allSettled(pages.map((page) => page.close()));
    await running?.chrome.close();
  }
}
