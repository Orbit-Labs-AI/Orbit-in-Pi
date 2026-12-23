import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  decodePrintableKey,
  isKeyRelease,
  matchesKey,
  parseKey,
  type Component,
  type KeyId,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { DashboardView, type DashboardHost, type DashboardPointer } from "../dashboard-view/view.ts";
import type { PiView } from "../pi-view.ts";
import type { AnswerTo, DashboardSource, Question } from "../protocol/questions.ts";
import { feed, isKnownKey } from "./terminal-keys.ts";
import type { DashboardWindow } from "./window.ts";

/** While changes stream in, the overlay is drawn at most this often. */
const REDRAW_MS = 50;
const MIN_COLUMNS = 24;

function heightIn(terminalRows = 34): number {
  return Math.max(14, Math.min(44, Math.floor(terminalRows * 0.85)));
}

function pointerOf({ type, button, wheelDelta, x: column, y: row }: TuiMouseEvent): DashboardPointer | undefined {
  if (type === "wheel" && wheelDelta) return { kind: wheelDelta < 0 ? "wheelUp" : "wheelDown", column, row };
  return type === "press" && button === "left" ? { kind: "click", column, row } : undefined;
}

interface OverlayOptions {
  readonly source: DashboardSource;
  /** Knows the theme Pi has by now. */
  readonly pi: Pick<PiView, "appearance">;
  /** The shortcut that opened it. An overlay holds the keys of shortcuts too, so it has to close itself with it. */
  readonly closeKey: string;
}

interface OverlayHost extends OverlayOptions {
  readonly tui: Pick<TUI, "requestRender">;
  close(): void;
}

/** The dashboard as a component of Pi's own interface, in the process that has the data. */
class DashboardOverlay implements Component, DashboardHost {
  readonly #options: OverlayHost;
  readonly #view: DashboardView;
  readonly #unsubscribe: () => void;
  #redraw: ReturnType<typeof setTimeout> | undefined;

  constructor(options: OverlayHost) {
    const { source, tui, pi } = options;
    this.#options = options;
    const truecolor = /^(?:truecolor|24bit)$/i.test(process.env.COLORTERM ?? "");
    this.#view = new DashboardView(this, { theme: pi.appearance, truecolor });
    this.refresh();
    this.#unsubscribe = source.subscribe((delta) => {
      this.#view.receive(delta);
      this.#redraw ??= setTimeout(() => {
        this.#redraw = undefined;
        tui.requestRender();
      }, REDRAW_MS).unref();
    });
  }

  render(width: number): string[] {
    this.#view.appearance(this.#options.pi.appearance);
    return this.#view.render(Math.max(MIN_COLUMNS, width), heightIn(process.stdout.rows));
  }

  invalidate(): void {
    this.refresh();
  }

  /** Pi's interface has the Kitty keyboard protocol on, in which Escape and the arrows look different: pi-tui names them. */
  handleInput(data: string): void {
    const { closeKey, tui } = this.#options;
    if (isKeyRelease(data)) return;
    if (closeKey && matchesKey(data, closeKey as KeyId)) {
      this.close();
      return;
    }
    const name = parseKey(data);
    const key = name && isKnownKey(name) ? name : decodePrintableKey(data);
    if (key) this.#view.press(key);
    else feed(this.#view, data);
    tui.requestRender();
  }

  /** In fullscreen mode Pi takes the reports of the mouse and hands them to components. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const pointer = pointerOf(event);
    if (!pointer) return undefined;
    this.#view.point(pointer);
    return { handled: true, render: true };
  }

  dispose(): void {
    clearTimeout(this.#redraw);
    this.#unsubscribe();
  }

  ask<Q extends Question>(question: Q, receive: (answer: AnswerTo<Q>) => void): void {
    receive(this.#options.source.answer(question));
  }

  refresh(): void {
    this.#view.receive({ type: "snapshot", snapshot: this.#options.source.getSnapshot() });
  }

  close(): void {
    this.#options.close();
  }
}

/** The dashboard over Pi, where there is no Rex. */
export class OverlayWindow implements DashboardWindow {
  readonly kind = "overlay";
  #closed = false;
  #done: (() => void) | undefined;

  constructor(ctx: ExtensionContext, options: OverlayOptions) {
    // As wide as the terminal: words of the chat beside it would look like a part of it.
    const overlayOptions = { width: "100%", maxHeight: "90%", anchor: "center" } as const;
    // Nobody waits for this: it settles when the user closes the overlay, and until then would hold up everything else.
    void ctx.ui
      .custom<void>(
        (tui, _theme, _keys, done) => {
          this.#done = () => done(undefined);
          if (this.#closed) this.#done();
          return new DashboardOverlay({ ...options, tui, close: () => void this.close() });
        },
        { overlay: true, overlayOptions },
      )
      .catch(() => undefined)
      .finally(() => {
        this.#closed = true;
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
    this.#done?.();
    return Promise.resolve(true);
  }
}
