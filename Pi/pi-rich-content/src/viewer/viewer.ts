import {
  isKeyRelease,
  matchesKey,
  type Component,
  type KeyId,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { IDLE_MS } from "../browser/pages.ts";
import { ViewerBars, type Segment } from "./bars.ts";
import type { Area } from "./camera.ts";
import type { ChatLink } from "./chat-link.ts";
import {
  MIN_CHAT_COLUMNS,
  MIN_PANEL_COLUMNS,
  showsSame,
  type ViewHost,
  type View,
  type DisplayState,
} from "./display.ts";
import { dockBeside, type Dock } from "./dock.ts";
import type { MediaItem } from "./media.ts";
import type { Stage, StageButton, StageHost } from "./stage.ts";
import { OVER_STAGE, UNDER_STAGE, type Command } from "./viewer-keys.ts";

export type Placement = "side" | "full";

interface ViewerOptions {
  readonly scope: ViewHost;
  readonly chat: ChatLink;
  stage(item: MediaItem, host: StageHost): Stage;
  external(item: MediaItem): StageButton | undefined;
  copy(text: string): void;
  closed(dismissed: boolean): void;
  /** Pi asked for everything to be drawn anew, as it does for a new theme. */
  invalidated(): void;
}

const HANDLED: TuiMouseEventResult = { handled: true, render: false };

/** The one viewer of a session: a title bar, a stage and a line of help around whatever is on show. */
export class Viewer implements Component {
  readonly wantsKeyRelease = true;
  readonly capturesViewportInput = true;
  readonly #options: ViewerOptions;
  readonly #bars: ViewerBars;
  #view: View | undefined;
  #item: MediaItem | undefined;
  #stage: Stage | undefined;
  #placement: Placement = "side";
  #dock: Dock | undefined;
  #finishFull: (() => void) | undefined;
  /** The share of the screen the panel takes; the user drags it. */
  #share = 0.5;
  #terminalColumns = 0;
  #focused = false;
  /** Who had the keyboard before the viewer took it. */
  #before: Component | null = null;
  /** Who had it when the viewer went over the whole screen. */
  #under: Component | null = null;
  #dragging = false;
  /** Set while the user has put it away: when that ends, and whether it had the keyboard. */
  #away: { readonly end: NodeJS.Timeout; readonly keyboard: boolean } | undefined;

  constructor(options: ViewerOptions) {
    this.#options = options;
    this.#bars = new ViewerBars(
      () => options.scope.ctx.ui.theme,
      () => this.#changed(),
    );
  }

  get state(): DisplayState {
    if (this.#away) return "away";
    return this.#item && this.#mounted ? "shown" : "closed";
  }

  get isOpen(): boolean {
    return this.state === "shown";
  }

  setVisible(shown: boolean, keyboard: boolean): void {
    const away = this.#away;
    if (shown === !away) return;
    if (away) {
      clearTimeout(away.end);
      this.#away = undefined;
      const focus = keyboard && away.keyboard;
      if (this.#view && this.#item)
        this.show({ ...this.#view, start: this.#item }, { placement: this.#placement, focus });
      return;
    }
    this.#away = { end: setTimeout(() => this.close(), IDLE_MS).unref(), keyboard: this.#focused };
    this.#releaseFocus();
    this.#stage?.suspend?.();
    this.#unmount();
    this.#options.scope.requestRender();
  }

  get item(): MediaItem | undefined {
    return this.isOpen ? this.#item : undefined;
  }

  get stage(): Stage | undefined {
    return this.isOpen ? this.#stage : undefined;
  }

  get placement(): Placement {
    return this.#placement;
  }

  /** Whether the user is typing into the viewer. Set by Pi when the keyboard moves. */
  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    if (this.#focused === value) return;
    this.#focused = value;
    this.#changed();
  }

  /** Whether something else than the input field waits for the user's keys, such as a dialog of Pi or an extension. */
  get dialogOpen(): boolean {
    const owner = this.#keyboard();
    // Every input field Pi can use has this method, and none of its dialogs.
    return owner !== null && owner !== this && !("getText" in owner);
  }

  /** Whether the screen has room for the chat and a panel, and Pi is in fullscreen mode. */
  canDock(): boolean {
    const screen = this.#screen;
    return (
      !this.#options.scope.pane &&
      screen?.mode === "fullscreen" &&
      screen.terminal.columns >= MIN_CHAT_COLUMNS + MIN_PANEL_COLUMNS
    );
  }

  area(placement: Placement): Area {
    const { columns, rows } = this.#screen?.terminal ?? { columns: 80, rows: 24 };
    const width = placement === "side" ? this.#panelColumns(columns) - 1 : columns;
    return { columns: width, rows: Math.max(1, rows - 2) };
  }

  /** Shows an item. `focus` also takes the keyboard; over the whole screen the viewer always has it. */
  show(view: View, options: { placement: Placement; focus: boolean }): void {
    this.#view = view;
    this.#enter(view.start);
    if (this.#away) return;
    const placement = options.placement === "side" && this.canDock() ? "side" : "full";
    if (!this.#mounted || placement !== this.#placement) this.#mount(placement);
    else this.#under = this.#keyboard();
    if (options.focus) this.#focus();
    this.#changed();
  }

  /** Closes what nobody can see any more, such as after a change of Pi's mode took the panel's place away. */
  reconcile(): void {
    if (this.#item && this.state === "closed") this.close(false);
  }

  /** Ends what is on show. Its pages stay for a while, unless the user is done with them. */
  close(dismissed = true): void {
    if (!this.#item && !this.#away) return;
    clearTimeout(this.#away?.end);
    this.#away = undefined;
    this.#releaseFocus();
    this.#stage?.dispose();
    this.#stage = undefined;
    this.#item = undefined;
    this.#view = undefined;
    this.#bars.clearNotice();
    this.#unmount();
    this.#options.closed(dismissed);
    this.#options.scope.requestRender();
  }

  notice(text: string): void {
    if (this.isOpen) this.#bars.notice(text);
  }

  render(width: number): string[] {
    const screen = this.#screen;
    const stage = this.#stage;
    if (!screen || !stage || !this.#item || this.#away || width < 1) return [];
    this.#followTerminal(screen.terminal.columns);
    const height = Math.max(1, screen.terminal.rows);
    const edge = this.#edge;
    const columns = Math.max(1, width - edge);
    // Back over the whole screen after a dialog, whose place the input field took: the keys belong to what is seen.
    if (!edge && !this.#focused) {
      queueMicrotask(() => {
        if (this.#finishFull && !this.#focused) screen.setFocus(this);
      });
    }
    this.#bars.begin();
    if (height < 4) return [...stage.render({ columns, rows: height })];
    const place = { edge, columns, row: height - 1 };
    const rows = stage.render({ columns, rows: height - 2 });
    const footer = this.#bars.footer(place, {
      stage,
      key: this.#shortcut,
      focused: this.#hasKeyboard,
      pane: this.#options.scope.pane,
      count: this.#view?.count() ?? 0,
    });
    const lines = [
      this.#bars.title(place, this.#item.title, this.#segments(stage), this.#hasKeyboard),
      ...Array.from({ length: height - 1 - footer.length }, (_, index) => rows[index] ?? ""),
      ...footer,
    ];
    if (!edge) return lines;
    const color = this.#focused || this.#dragging ? "accent" : "borderMuted";
    const border = this.#options.scope.ctx.ui.theme.fg(color, "│");
    return lines.map((line) => border + line);
  }

  /** Every row is made from the current state, so nothing is kept here. */
  invalidate(): void {
    this.#options.invalidated();
  }

  handleInput(data: string): void {
    const stage = this.#stage;
    if (!stage) return;
    // Only a page wants to know that a key was let go.
    if (isKeyRelease(data)) {
      if (stage.takesKeys) stage.key(data);
      return;
    }
    if (this.#isShortcut(data)) this.#options.chat.toggle();
    else if (stage.question !== undefined || (stage.holdsEscape && matchesKey(data, "escape"))) {
      stage.key(data);
      this.#changed();
    } else if (!stage.editing && matchesKey(data, "q")) this.close();
    else if (!this.#command(data, OVER_STAGE)) {
      if (stage.key(data)) this.#changed();
      else this.#command(data, UNDER_STAGE);
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const stage = this.#stage;
    if (!stage) return undefined;
    const edge = this.#edge;
    if (this.#dragging || (edge && event.x === 0 && event.type === "press")) return this.#divide(event);
    const button = this.#bars.at(event.x, event.y);
    this.#bars.hover(button);
    if (event.y === 0 || event.y === event.height - 1) {
      if (event.type === "click" && event.button === "left") button?.run();
      return HANDLED;
    }
    const area = { columns: event.width - edge, rows: event.height - 2 };
    if (event.type === "press" && !this.#focused) this.#rememberFocus();
    const inside = { ...event, x: event.x - edge, y: event.y - 1, width: area.columns, height: area.rows };
    return stage.mouse(inside, area) ?? HANDLED;
  }

  /** Gives the keyboard back to the chat; over the whole screen that closes the viewer. */
  leave(): void {
    if (this.#options.scope.pane) this.#options.scope.pane.focusChat();
    else if (this.#placement === "full") this.close(false);
    else this.#releaseFocus();
  }

  step(by: number): void {
    const count = this.#view?.count() ?? 0;
    if (count > 1) this.jump((this.#index + by + count) % count);
  }

  jump(index: number): void {
    this.#view?.select(index, (item) => this.#go(item));
  }

  openOutside(): void {
    this.#external?.run();
  }

  togglePlacement(): void {
    if (this.#placement === "full" && !this.canDock()) return;
    this.#releaseFocus();
    this.#mount(this.#placement === "full" ? "side" : "full");
    this.#focus();
    this.#changed();
  }

  get #screen(): TUI | undefined {
    return this.#options.scope.surface.screen;
  }

  get #mounted(): boolean {
    return this.#placement === "side" ? this.#dock?.mounted === true : this.#finishFull !== undefined;
  }

  /** Whether what the user types arrives here. */
  get #hasKeyboard(): boolean {
    return this.#options.scope.pane?.focused ?? this.#focused;
  }

  get #edge(): number {
    return this.#placement === "side" ? 1 : 0;
  }

  get #external(): StageButton | undefined {
    return this.#item && this.#options.external(this.#item);
  }

  get #shortcut(): string {
    return this.#options.scope.settings.get("keys.viewer");
  }

  #isShortcut(data: string): boolean {
    // SAFETY: the setting accepts only modifiers with one key, which is what a KeyId is.
    return this.#shortcut !== "" && matchesKey(data, this.#shortcut as KeyId);
  }

  #command(data: string, commands: readonly Command[]): boolean {
    const command = commands.find(({ keys }) => keys.some((key) => matchesKey(data, key)));
    command?.run(this);
    return command !== undefined;
  }

  #changed(): void {
    if (this.isOpen) this.#options.scope.requestRender();
    // Once whatever is going on now is done.
    else queueMicrotask(() => this.reconcile());
  }

  #enter(item: MediaItem): void {
    const same = this.#item !== undefined && this.#stage !== undefined && showsSame(this.#item, item);
    this.#item = item;
    if (same) return;
    this.#stage?.dispose();
    this.#stage = this.#options.stage(item, {
      theme: () => this.#options.scope.ctx.ui.theme,
      chat: this.#options.chat,
      changed: () => this.#changed(),
      mounted: () => this.isOpen,
      typing: () => this.#focused,
      notice: (text) => this.notice(text),
      copy: (text) => this.#options.copy(text),
      leave: () => this.leave(),
    });
  }

  #go(item: MediaItem | undefined): void {
    if (item) this.#enter(item);
    this.#changed();
  }

  get #index(): number {
    return this.#item ? (this.#view?.index(this.#item.key) ?? -1) : -1;
  }

  #panelColumns(terminal: number): number {
    return Math.max(MIN_PANEL_COLUMNS, Math.min(terminal - MIN_CHAT_COLUMNS, Math.round(terminal * this.#share)));
  }

  #mount(placement: Placement): void {
    this.#unmount();
    this.#placement = placement;
    const screen = this.#screen;
    if (!screen) return;
    this.#terminalColumns = screen.terminal.columns;
    if (placement === "side") {
      this.#dock = dockBeside(screen, this, this.#panelColumns(screen.terminal.columns));
      if (this.#dock) return;
      this.#placement = "full";
    }
    this.#cover();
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
    this.#under = this.#keyboard();
    // A dialog opens below the viewer and would wait there unseen, so the viewer is out of its way until it is answered.
    const visible = (): boolean => !this.dialogOpen || this.#keyboard() === this.#under;
    const { scope } = this.#options;
    if (scope.pane) {
      const screen = this.#screen;
      if (screen && "setLayoutRoot" in screen && typeof screen.setLayoutRoot === "function") {
        screen.setLayoutRoot(this);
        screen.setFocus(this);
        done = () => screen.setFocus(null);
      }
      return;
    }
    void scope.ctx.ui
      .custom<void>(
        (_screen, _theme, _keys, close) => {
          done = () => close();
          if (finished) queueMicrotask(done);
          return this;
        },
        { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", visible } },
      )
      .catch(() => {
        // Pi showed no overlay, so there is nothing to finish either.
        if (this.#finishFull === finish) this.#finishFull = undefined;
        this.reconcile();
      });
  }

  #unmount(): void {
    this.#dock?.remove();
    this.#dock = undefined;
    this.#finishFull?.();
  }

  /** Keeps the panel's share when the window changes; without room for both, the viewer closes. */
  #followTerminal(columns: number): void {
    if (this.#placement !== "side" || columns === this.#terminalColumns) return;
    this.#terminalColumns = columns;
    const dock = this.#dock;
    queueMicrotask(() => {
      if (dock !== this.#dock) return;
      if (this.canDock()) dock?.resize(this.#panelColumns(columns));
      else this.close(false);
    });
  }

  #keyboard(): Component | null {
    // SAFETY: a method of Pi's screens that the TUI type does not name; it is checked by the optional call.
    const screen = this.#screen as (TUI & { getFocusedComponent?(): Component | null }) | undefined;
    return screen?.getFocusedComponent?.() ?? null;
  }

  #rememberFocus(): void {
    const owner = this.#keyboard();
    if (owner !== this) this.#before = owner;
  }

  #focus(): void {
    if (this.#placement !== "side" || this.#focused) return;
    this.#rememberFocus();
    this.#screen?.setFocus(this);
  }

  #releaseFocus(): void {
    if (this.#placement === "side" && this.#focused && this.#before) this.#screen?.setFocus(this.#before);
    this.#before = null;
  }

  /** Dragging the panel's edge changes its share; the chat is laid out again once the button is let go. */
  #divide(event: TuiMouseEvent): TuiMouseEventResult {
    if (event.type === "press") this.#dragging = true;
    else if (event.type === "release") {
      this.#dragging = false;
      const columns = this.#screen?.terminal.columns ?? 0;
      if (columns) this.#share = Math.max(0.2, Math.min(0.8, (columns - event.screenX) / columns));
      this.#dock?.resize(this.#panelColumns(columns));
    }
    return { handled: true, capture: event.type === "press", render: true };
  }

  #segments(stage: Stage): Segment[] {
    const count = this.#view?.count() ?? 0;
    const external = this.#external;
    const placement = this.#placement === "side" ? "Full" : "Side";
    return [
      ...(count > 1
        ? [
            { label: "‹", rank: 1, run: () => this.step(-1) },
            { label: `${this.#index + 1}/${count}`, rank: 1 },
            { label: "›", rank: 1, run: () => this.step(1) },
          ]
        : []),
      ...stage.buttons.map((button) => ({ label: button.label, rank: 4, run: () => button.run() })),
      ...(this.#edge || this.canDock() ? [{ label: placement, rank: 3, run: () => this.togglePlacement() }] : []),
      ...(external ? [{ label: external.label, rank: 2, run: () => external.run() }] : []),
      { label: "Close", rank: 0, run: () => this.close() },
    ];
  }
}
