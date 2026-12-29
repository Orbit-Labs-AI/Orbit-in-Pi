import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Colors } from "../dashboard-view/colors.ts";
import { DashboardView, type DashboardHost } from "../dashboard-view/view.ts";
import { showPanel } from "../kit/layout/show.ts";
import type { PiView } from "../pi-view.ts";
import type { DashboardSource } from "../protocol/questions.ts";
import type { DashboardWindow } from "./window.ts";

/** While changes stream in, the overlay is drawn at most this often. */
const REDRAW_MS = 50;

interface OverlayOptions {
  readonly source: DashboardSource;
  /** Knows the theme Pi has by now. */
  readonly pi: Pick<PiView, "appearance">;
  /** The shortcut that opened it. An overlay holds the keys of shortcuts too, so it has to close itself with it. */
  readonly closeKey: string;
}

/** The dashboard over Pi, where there is no Rex, in the process that has the data. */
export class OverlayWindow implements DashboardWindow {
  readonly kind = "overlay";
  readonly #closing = new AbortController();
  #closed = false;

  constructor(ctx: ExtensionContext, { source, pi, closeKey }: OverlayOptions) {
    const colors = new Colors(pi.appearance, /^(?:truecolor|24bit)$/i.test(process.env.COLORTERM ?? ""));
    let stop = (): void => undefined;
    const options = { look: colors, quit: "q", closeKey: closeKey || undefined, signal: this.#closing.signal };
    const closed = (): void => {
      this.#closed = true;
      stop();
    };
    // Nobody waits for this: it settles when the user closes the overlay, and until then would hold up everything else.
    void showPanel(
      ctx.ui,
      (panel) => {
        const host: DashboardHost = {
          appearance: () => pi.appearance,
          ask: (question, receive) => receive(source.answer(question)),
          refresh: () => view.receive({ type: "snapshot", snapshot: source.getSnapshot() }),
        };
        const view = new DashboardView(panel, host, colors);
        host.refresh();
        let redraw: ReturnType<typeof setTimeout> | undefined;
        const unsubscribe = source.subscribe((delta) => {
          if (!view.receive(delta)) return;
          redraw ??= setTimeout(() => {
            redraw = undefined;
            panel.redraw();
          }, REDRAW_MS).unref();
        });
        stop = () => {
          clearTimeout(redraw);
          unsubscribe();
        };
        return view;
      },
      options,
    ).then(closed, (error: unknown) => {
      closed();
      ctx.ui.notify(`Pi Metrics could not open its dashboard: ${String(error)}`, "error");
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  alive(): Promise<boolean> {
    return Promise.resolve(!this.#closed);
  }

  /** It has the keyboard as long as it is open. */
  focus(): Promise<boolean> {
    return this.alive();
  }

  resize(): Promise<boolean> {
    return Promise.resolve(true);
  }

  close(): Promise<boolean> {
    this.#closed = true;
    this.#closing.abort();
    return Promise.resolve(true);
  }
}
