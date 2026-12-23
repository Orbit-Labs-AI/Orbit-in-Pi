import { createHash } from "node:crypto";
import { join } from "node:path";
import { JobQueue } from "../kit/process-state.ts";
import { Chrome } from "./chrome.ts";
import { Downloads, downloadFolder } from "./downloads.ts";
import { FilePage, type PageEvents } from "./page.ts";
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
}

const MAX_PAGES = 4;
/** An unused browser ends after this long; its pages load again when they are opened. */
const IDLE_MS = 10 * 60_000;

interface Running {
  readonly chrome: Chrome;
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
  readonly #shown = new Set<string>();
  #idle: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor(options: PageBrowserOptions) {
    this.#options = options;
    this.#downloads = new Downloads({
      folder: options.downloadFolder ?? downloadFolder(),
      asker: (frameId) => [...this.#open].find((page) => this.#shown.has(page.file) && page.ownsFrame(frameId)),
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

  /** The pages in use: they are never closed for being old, and while there is one the browser stays. */
  use(file: string, shown: boolean): void {
    if (shown) this.#shown.add(file);
    else this.#shown.delete(file);
    this.#rest();
  }

  async refreshAppearance(): Promise<void> {
    const value = this.#options.appearance();
    await Promise.allSettled([...this.#open].map((page) => page.appearance(value)));
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    await this.#jobs.run(() => this.#stop());
  }

  async #find(file: string, known: Promise<FilePage> | undefined, retry: boolean): Promise<FilePage> {
    const open = await known?.catch(() => undefined);
    if (open?.stuck && !retry && !(await open.stale())) return open;
    return this.#jobs.run(async () => {
      const { chrome, online, scale } = await this.#browser(retry);
      if (open && !open.closed && (await open.responds())) return open;
      if (open) this.#open.delete(open);
      const { appearance, events, stateFolder } = this.#options;
      const id = createHash("sha256").update(file).digest("hex").slice(0, 32);
      const page = await FilePage.open(chrome, file, {
        online,
        scale,
        appearance: appearance(),
        stateFile: join(stateFolder, `${id}.json`),
        events: events(file),
      });
      this.#open.add(page);
      return page;
    });
  }

  /**
   * Chrome draws at one scale and one network policy for its whole life, so another font size or display starts a new one.
   * That loads every page again, so while the user has done something in one it waits until they reload a page.
   */
  async #browser(reload: boolean): Promise<Running> {
    if (this.#disposed) throw new Error("The session has ended.");
    const current = this.#running;
    const scale = this.#options.scale();
    const online = this.#options.online();
    const keep = !reload && [...this.#open].some((page) => page.inUse);
    if (current?.chrome.running && current.online === online && (keep || current.scale === scale)) return current;
    await this.#stop();
    const chrome = await Chrome.launch({ executable: this.#options.executable(), scale, hosts: pageHosts(online) });
    this.#running = { chrome, scale, online };
    await this.#downloads.follow(chrome);
    return this.#running;
  }

  #evict(): void {
    for (const [file, page] of this.#pages) {
      if (this.#pages.size <= MAX_PAGES) return;
      if (this.#shown.has(file)) continue;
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
    if (this.#shown.size || this.#disposed) return;
    this.#idle = setTimeout(() => {
      void this.#jobs.run(() => (this.#shown.size ? undefined : this.#stop()));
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
