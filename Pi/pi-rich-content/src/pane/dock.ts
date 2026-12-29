import {
  isKeyRelease,
  type Component,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import type { Surface } from "../host/surface.ts";
import {
  fitsBeside,
  MIN_CHAT_COLUMNS,
  MIN_PANEL_COLUMNS,
  type Frame,
  type Layout,
  type Placement,
} from "../viewer/display.ts";
import { dockBeside, type Dock } from "./layout.ts";

function keyboardOf({ screen }: Surface): Component | null {
  return (screen as (TUI & { getFocusedComponent?(): Component | null }) | undefined)?.getFocusedComponent?.() ?? null;
}

/** A panel over the chat, and who had the keyboard before it. */
interface Overlay {
  readonly component: Component;
  readonly preFocus: Component | null;
}

/** Pi's TUI keeps its panels to itself, so what is read here is checked. */
function overlayOf({ screen }: Surface, component: Component): Overlay | undefined {
  const { overlayStack } = (screen ?? {}) as unknown as { overlayStack?: unknown };
  if (!Array.isArray(overlayStack)) return undefined;
  return overlayStack.find((overlay: Overlay) => overlay.component === component);
}

/** Who has the keyboard; for a panel also who gets it back from there, for it can close while the viewer has it. */
class KeyboardOwner {
  readonly #surface: Surface;
  readonly #owners: { readonly component: Component; readonly overlay: Overlay | undefined }[] = [];

  constructor(surface: Surface) {
    this.#surface = surface;
    let component = keyboardOf(surface);
    while (component && !this.#owners.some((known) => known.component === component)) {
      const overlay = overlayOf(surface, component);
      this.#owners.push({ component, overlay });
      component = overlay?.preFocus ?? null;
    }
  }

  /** The first of them that is still there. */
  get now(): Component | undefined {
    return this.#owners.find(({ component, overlay }) => !overlay || overlayOf(this.#surface, component))?.component;
  }
}

/** Whether something else than an input field or the viewer waits for the user's keys, such as a question of Pi. */
export function dialogOpen(surface: Surface): boolean {
  const owner = keyboardOf(surface);
  return owner !== null && !(owner instanceof Panel) && !("getText" in owner);
}

export class Panel implements Layout, Component {
  readonly wantsKeyRelease = true;
  readonly capturesViewportInput = true;
  readonly #scope: SessionScope;
  #frame: Frame | undefined;
  #dock: Dock | undefined;
  #finishFull: (() => void) | undefined;
  #before: KeyboardOwner | undefined;
  #under: KeyboardOwner | undefined;
  #dragging = false;
  share = 0.5;
  /** The columns Pi will have once a pane beside it has closed. */
  coming = 0;

  readonly #narrow: (() => void) | undefined;

  constructor(scope: SessionScope, narrow?: () => void) {
    this.#scope = scope;
    this.#narrow = narrow;
  }

  get placement(): Placement {
    return this.#dock ? "side" : "full";
  }

  get mounted(): boolean {
    return this.#dock?.mounted ?? !!this.#finishFull;
  }

  get focused(): boolean {
    return this.#frame?.focused ?? false;
  }

  set focused(value: boolean) {
    if (this.#frame) this.#frame.focused = value;
  }

  get dialogOpen(): boolean {
    return dialogOpen(this.#scope.surface);
  }

  get room(): number {
    return Math.max(this.coming, this.#scope.surface.screen?.terminal.columns ?? 0);
  }

  canDock(): boolean {
    return this.#scope.surface.fullscreen && fitsBeside(this.room);
  }

  width(columns: number): number {
    return Math.max(MIN_PANEL_COLUMNS, Math.min(columns - MIN_CHAT_COLUMNS, Math.round(columns * this.share)));
  }

  mount(frame: Frame, requested: Placement, focus: boolean): void {
    const side = requested === "side" && this.canDock();
    if (!this.mounted || !!this.#dock !== side) {
      this.unmount();
      this.#frame = frame;
      if (side) this.#dock = dockBeside(this.#scope.surface, this, (width) => this.#columns(width));
      if (!this.#dock) this.#cover();
    } else this.#rememberUnder();
    if (focus) this.focus();
    this.#scope.requestRender();
  }

  focus(): void {
    if (!this.#dock || this.focused) return;
    this.#rememberFocus();
    this.#scope.surface.screen?.setFocus(this);
  }

  #columns(width: number): number {
    if (fitsBeside(width)) return this.width(width);
    const dock = this.#dock;
    queueMicrotask(() => {
      if (dock !== this.#dock || this.canDock()) return;
      if (this.#narrow) this.#narrow();
      else this.#frame?.close(false);
    });
    return 0;
  }

  #cover(): void {
    let finished = false;
    let done: (() => void) | undefined;
    const finish = (): void => {
      finished = true;
      if (this.#finishFull === finish) this.#finishFull = undefined;
      done?.();
    };
    this.#finishFull = finish;
    this.#rememberUnder();
    // A dialog opens below the viewer and would wait there unseen until answered.
    const visible = (): boolean => !this.dialogOpen || keyboardOf(this.#scope.surface) === this.#under?.now;
    void this.#scope.ctx.ui
      .custom<void>(
        (_screen, _theme, _keys, close) => {
          done = () => close();
          if (finished) queueMicrotask(done);
          return this;
        },
        { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", visible } },
      )
      .catch(() => {
        if (this.#finishFull !== finish) return;
        this.#finishFull = undefined;
        this.#frame?.reconcile();
      });
  }

  unmount(): void {
    this.#releaseFocus();
    this.#dock?.remove();
    this.#dock = undefined;
    this.#finishFull?.();
    this.#frame = undefined;
    this.#dragging = false;
  }

  /** Who has the keyboard under a full viewer. Laid out again, that viewer has it itself. */
  #rememberUnder(): void {
    const { surface } = this.#scope;
    if (keyboardOf(surface) !== this) this.#under = new KeyboardOwner(surface);
  }

  #rememberFocus(): void {
    const { surface } = this.#scope;
    if (keyboardOf(surface) !== this) this.#before = new KeyboardOwner(surface);
  }

  #releaseFocus(): void {
    const before = this.#before?.now;
    if (this.#dock && this.focused && before) this.#scope.surface.screen?.setFocus(before);
    this.#before = undefined;
  }

  leave(): void {
    if (this.#dock) this.#releaseFocus();
    else this.#frame?.close(false);
  }

  /** Gives a key to whoever has the keyboard in the chat, or had it before the viewer. */
  pass(data: string): void {
    const owner = keyboardOf(this.#scope.surface);
    const heir = owner === this ? (this.#before ?? this.#under)?.now : owner;
    // Pi tells only those who ask for it that a key was let go. The input field would take it for the key once more.
    if (!isKeyRelease(data) || heir?.wantsKeyRelease) heir?.handleInput?.(data);
  }

  render(width: number): readonly string[] {
    if (!this.#frame || width < 1) return [];
    if (!this.#dock) {
      // Pi gives the keyboard to the editor after a dialog. The overlay gets it back only once it is visible.
      if (!this.focused)
        queueMicrotask(() => {
          if (this.#finishFull && !this.focused) this.#scope.surface.screen?.setFocus(this);
        });
      return this.#frame.render(width);
    }
    const color = this.focused || this.#dragging ? "accent" : "borderMuted";
    const border = this.#scope.ctx.ui.theme.fg(color, "│");
    return this.#frame.render(width - 1).map((line) => border + line);
  }

  invalidate(): void {
    this.#frame?.invalidate();
  }

  handleInput(data: string): void {
    this.#frame?.handleInput?.(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const edge = this.#dock ? 1 : 0;
    if (this.#dragging || (edge && event.x === 0 && event.type === "press")) return this.#divide(event);
    if (event.type === "press" && !this.focused) this.#rememberFocus();
    return this.#frame?.handleMouse?.({ ...event, x: event.x - edge, width: event.width - edge });
  }

  #divide(event: TuiMouseEvent): TuiMouseEventResult {
    if (event.type === "press") this.#dragging = true;
    else if (event.type === "release") {
      this.#dragging = false;
      const columns = this.#scope.surface.screen?.terminal.columns ?? 0;
      if (columns) this.share = Math.max(0.2, Math.min(0.8, (columns - event.screenX) / columns));
    }
    return { handled: true, capture: event.type === "press", render: true };
  }
}
