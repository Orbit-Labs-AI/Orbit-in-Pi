import {
  getKeybindings,
  isKeyRelease,
  isKeyRepeat,
  matchesKey,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import { KITTY_REPLY_MS } from "../terminal/kitty-file.ts";
import { observeFrames } from "../terminal/kitty-frames.ts";
import { clickedClose } from "../viewer/bars.ts";
import type { Frame, Placement } from "../viewer/display.ts";
import type { Stand } from "../viewer/saved-view.ts";
import { togglesViewer } from "../viewer/viewer-keys.ts";
import { Panel } from "./dock.ts";
import type { Output, Screen, ToViewer } from "./protocol.ts";

export interface DockHost {
  away(): boolean;
  toggle(): void;
  send(message: ToViewer): void;
  /** `temporary` where nobody has asked for that: the viewer comes back with its place. */
  hide(temporary: boolean): void;
  changed(): void;
}

/** So long the columns of a closed pane may take to reach Pi. */
const SETTLE_MS = 500;
/** A viewer that has not said by then whether it takes the key that ends Pi hangs. */
const EXIT_MS = 1000;

/** Pi's end of the dock. Pi needs the answers about capture, focus and Escape before the next key arrives. */
export class DockView implements Frame {
  readonly #scope: SessionScope;
  readonly #panel: Panel;
  readonly #host: DockHost;
  readonly #frames: ReturnType<typeof observeFrames>;
  readonly #unlisten: () => void;
  readonly #images = new Map<string, number>();
  #draining = false;
  /** Where it stood in a pane, for when it goes back there. */
  readonly #side: Stand["side"];
  /** What the user chose. Without room for both, the viewer covers the chat until there is. */
  #wish: Placement;
  #settling: NodeJS.Timeout | undefined;
  /** The key that ends Pi, until the viewer has said whether it takes it. */
  #exit: { readonly key: string; readonly late: NodeJS.Timeout } | undefined;
  #rows: string[] = [];
  #focused = false;
  #holdsEscape = false;
  #live = false;
  #width = 0;
  #height = 0;
  #share = 0;

  /** `coming` are the columns Pi will have once the pane the viewer comes from has closed. */
  constructor(scope: SessionScope, host: DockHost, stand: Stand | undefined, focus: boolean, coming = 0) {
    const { screen } = scope.surface;
    if (!screen || !scope.surface.fullscreen || !scope.surface.showsPages)
      throw new Error("The dock needs fullscreen Pi with Kitty picture cells.");
    this.#scope = scope;
    this.#host = host;
    this.#side = stand?.side;
    this.#panel = new Panel(scope, () => this.#host.changed());
    this.#panel.share = stand?.share ?? 0.5;
    this.#panel.coming = coming;
    this.#frames = observeFrames(screen.terminal, {
      draining: () => {
        this.#draining = true;
        const now = performance.now();
        for (const until of this.#images.values()) if (until > now) return KITTY_REPLY_MS;
        return undefined;
      },
      cleared: () => {
        if (!this.#over) host.send({ type: "cleared" });
      },
    });
    this.#unlisten = screen.addInputListener((data) => {
      const id = /^\x1b_Gi=(\d+)[,;]/.exec(data)?.[1];
      if (!id || !this.#images.has(id)) return;
      this.#images.set(id, 0);
      host.send({ type: "input", data });
      return { consume: true };
    });
    this.#wish = stand?.full ? "full" : "side";
    this.#mount(focus);
  }

  #mount(focus: boolean): void {
    this.#live = false;
    this.#panel.mount(this, this.#wish, focus);
    this.#live = true;
    this.#share = this.#panel.share;
  }

  #turn(focus: boolean): void {
    this.#mount(focus);
    this.#host.send({ type: "screen", screen: this.spec });
    this.#host.changed();
  }

  /** The pane has closed. Its columns reach Pi a moment later, or another pane beside it got them. */
  settle(): void {
    this.#settling = setTimeout(() => {
      this.#panel.coming = 0;
      if (this.#wish === "side" && !this.#panel.canDock()) this.#turn(this.focused);
    }, SETTLE_MS).unref();
  }

  get spec(): Screen {
    const terminal = this.#scope.surface.screen!.terminal;
    const placement = this.#panel.placement;
    this.#width = placement === "full" ? terminal.columns : this.#panel.width(this.#panel.room) - 1;
    this.#height = terminal.rows;
    return {
      type: "dock",
      placement,
      canDock: this.#panel.canDock(),
      focused: this.focused,
      columns: this.#width,
      rows: this.#height,
      kitty: !!terminal.kittyProtocolActive,
    };
  }

  /** Whether it takes its columns from the chat. */
  get beside(): boolean {
    return this.#panel.placement === "side";
  }

  get stand(): Stand {
    const side = this.#side ? { side: this.#side } : {};
    return { place: "dock", full: this.#wish === "full", share: this.#panel.share, ...side };
  }

  get focused(): boolean {
    return this.#focused;
  }
  set focused(value: boolean) {
    if (value === this.#focused) return;
    this.#focused = value;
    if (this.#live) this.#host.send({ type: "focus", focused: value });
  }

  focus(where: "chat" | "viewer"): void {
    if (where === "chat") this.#panel.leave();
    else this.#panel.focus();
  }

  /**
   * Pi has taken its fullscreen screen down. When it quits, another one prints the chat, and nobody reads what the
   * terminal answers to a picture: the shell would get it.
   */
  get #over(): boolean {
    const { fullscreen, screen } = this.#scope.surface;
    return this.#draining || !fullscreen || !screen || Reflect.get(screen, "stopped") === true;
  }

  output(message: Output): void {
    if (message.type === "draw") {
      const id = /(?:^|,)i=(\d+)[,;]/.exec(message.text)?.[1];
      const removes = message.text.includes("a=d,d=I,");
      if (this.#over && !removes) return;
      if (id && removes) this.#images.delete(id);
      else if (id && message.text.includes(",t=f;")) this.#images.set(id, performance.now() + KITTY_REPLY_MS);
      this.#frames.write(message.text);
    } else if (message.type === "rows") {
      this.#holdsEscape = message.holdsEscape;
      this.#rows.length = message.length;
      for (const [row, text] of message.changed) this.#rows[row] = text;
      this.#scope.requestRender();
    } else if (message.type === "exit") {
      this.#answered(message.taken);
    } else if (message.type === "full") {
      this.#wish = this.beside ? "full" : "side";
      this.#turn(true);
    }
  }

  render(columns: number): readonly string[] {
    if (this.#wish === "side" && !this.beside && this.#panel.canDock())
      queueMicrotask(() => {
        if (this.#live && !this.beside && this.#panel.canDock()) this.#turn(this.focused);
      });
    const rows = this.#scope.surface.height;
    if (columns > 0 && (columns !== this.#width || rows !== this.#height)) {
      this.#width = columns;
      this.#height = rows;
      this.#host.send({ type: "resize", columns, rows });
    }
    if (this.#share !== this.#panel.share) {
      this.#share = this.#panel.share;
      this.#host.changed();
    }
    return this.#rows.length ? this.#rows : [" Opening…"];
  }

  invalidate(): void {
    this.#host.changed();
  }

  handleInput(data: string): void {
    if (togglesViewer(data, this.#scope.settings.get("keys.viewer"))) {
      if (!isKeyRelease(data) && !isKeyRepeat(data)) this.#host.toggle();
      return;
    }
    // The toggle and the first words for the chat can be in the same terminal read.
    if (this.#host.away()) return this.#panel.pass(data);
    if (!this.#holdsEscape && matchesKey(data, "escape") && !isKeyRelease(data)) return this.#panel.leave();
    if (!this.#endsPi(data)) return this.#host.send({ type: "input", data });
    if (this.#exit) return;
    this.#exit = { key: data, late: setTimeout(() => this.#answered(false), EXIT_MS) };
    this.#host.send({ type: "input", data, exit: true });
  }

  /** As at the prompt: only while nothing is written there. */
  #endsPi(data: string): boolean {
    if (isKeyRelease(data) || !getKeybindings().matches(data, "app.exit")) return false;
    return this.#scope.ctx.ui.getEditorText() === "";
  }

  #answered(taken: boolean): void {
    const exit = this.#exit;
    this.#exit = undefined;
    clearTimeout(exit?.late);
    if (exit && !taken) this.#panel.pass(exit.key);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
    this.#host.send({ type: "mouse", event });
    if (clickedClose(event)) this.withdraw();
    const press = event.type === "press" && event.y > 0 && event.y < event.height - 1;
    return { handled: true, focus: press, capture: press, render: false };
  }

  /** Pi takes its screen down when it leaves fullscreen mode, and also when it quits, before any extension hears of that. */
  reconcile(): void {
    if (this.#live && !this.#panel.mounted) this.#host.hide(true);
  }

  close(): void {
    if (this.#live) this.#host.hide(false);
  }

  /** Gives the chat its place and the keyboard back, while the viewer still takes its pictures from the terminal. */
  withdraw(): void {
    clearTimeout(this.#settling);
    this.#live = false;
    this.#panel.unmount();
    this.#answered(false);
  }

  /** The viewer did not let go, and stays. */
  restore(): void {
    this.#mount(false);
  }

  dispose(): void {
    this.withdraw();
    this.#unlisten();
    this.#frames.dispose();
  }
}
