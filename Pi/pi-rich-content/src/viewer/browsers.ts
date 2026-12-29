import { stateFolder } from "../artifacts/store.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import type { PageEvents } from "../browser/page.ts";
import { PageBrowser } from "../browser/pages.ts";

interface Source {
  executable(): string | undefined;
  online(): boolean;
  scale(): number;
  appearance(): "dark" | "light";
}

interface Destination {
  events(file: string, generated: boolean): PageEvents;
  saved(file: string, path: string | undefined): void;
}

/** Chrome applies proxy and DNS rules to an entire process. Pages made with HTML never share one with local files. */
export class Browsers {
  readonly #local: PageBrowser;
  readonly #online: PageBrowser;
  #destination: Destination | undefined;
  source: Source;
  readonly window: boolean;

  constructor(agentDir: string, initial: Source, window = false) {
    this.source = initial;
    this.window = window;
    const create = (generated: boolean) =>
      new PageBrowser({
        stateFolder: stateFolder(agentDir),
        window,
        executable: () => this.source.executable(),
        online: () => generated && this.source.online(),
        scale: () => this.source.scale(),
        appearance: () => this.source.appearance(),
        saved: (file, path) => this.#destination?.saved(file, path),
        events: (file) => {
          if (!this.#destination) throw new Error("The viewer is not attached.");
          return this.#destination.events(file, generated);
        },
      });
    this.#local = create(false);
    this.#online = create(true);
  }

  /** Chrome can start while the viewer loads. Its first page needs a place for input and notices. */
  attach(destination: Destination): void {
    this.#destination = destination;
  }

  for(generated = false): PageBrowser {
    return generated ? this.#online : this.#local;
  }

  /** The page may still have to open before it can go to a quotation or to where the reader left off. */
  goTo(
    { generated, path }: { readonly path: string; readonly generated?: boolean },
    passage?: PassagePlace,
    spot?: unknown,
  ): void {
    if (!passage && spot === undefined) return;
    void this.for(generated)
      .page(path)
      .then((page) => (passage ? page.activity.hold(() => page.replies.reveal(passage)) : page.spot.goBack(spot)))
      .catch(() => undefined);
  }

  refreshAppearance(): void {
    void this.#local.refreshAppearance();
    void this.#online.refreshAppearance();
  }

  refreshMarks(): void {
    void this.#local.refreshMarks();
    void this.#online.refreshMarks();
  }

  async release(): Promise<void> {
    await Promise.all([this.#local.release(), this.#online.release()]);
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([this.#local.dispose(), this.#online.dispose()]);
  }
}
