import {
  isKeyRelease,
  isKeyRepeat,
  matchesKey,
  type Component,
  type KeyId,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { IDLE_MS } from "../browser/pages.ts";
import { displayPath } from "../files/names.ts";
import { asked, everything, type Above } from "./above.ts";
import { CLOSE, FRAMED, hintsFor, ViewerBars, type Gallery, type Segment } from "./bars.ts";
import type { Area } from "./camera.ts";
import type { ChatLink } from "./chat-link.ts";
import { showsSame, type ViewHost, type View, type DisplayState, type Layout, type Placement } from "./display.ts";
import type { MediaItem } from "./media.ts";
import type { Stage, StageButton, StageHost } from "./stage.ts";
import { OVER_STAGE, togglesViewer, UNDER_STAGE, type Command } from "./viewer-keys.ts";

interface ViewerOptions {
  readonly scope: ViewHost;
  readonly chat: ChatLink;
  readonly layout: Layout;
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
  #above: Above | undefined;
  /** The first row of what stands over the stage. */
  #aboveFrom = 0;
  #placement: Placement = "side";
  #focused = false;
  /** Where the button went down. A drag belongs to it until its end, also over the bars and beside the viewer. */
  #pressed: Stage | undefined;
  /** Set while the user has put it away: when that ends, and whether it had the keyboard. */
  #away: { readonly end: NodeJS.Timeout | undefined; readonly keyboard: boolean; next?: View } | undefined;

  constructor(options: ViewerOptions) {
    this.#options = options;
    this.#bars = new ViewerBars(
      () => options.scope.ctx.ui.theme,
      () => this.#changed(),
    );
  }

  get state(): DisplayState {
    if (this.#away) return "away";
    return this.#item && this.#options.layout.mounted ? "shown" : "closed";
  }

  get isOpen(): boolean {
    return this.state === "shown";
  }

  setVisible(shown: boolean, keyboard: boolean, temporary = false): void {
    const away = this.#away;
    if (shown === !away) return;
    if (away) {
      clearTimeout(away.end);
      this.#away = undefined;
      if (!this.#view || !this.#item) return;
      const next = away.next ?? { ...this.#view, start: this.#item };
      if (showsSame(this.#item, next.start)) this.#stage?.attach?.(this.#options.scope.surface.screen);
      this.show(next, { placement: this.#placement, focus: keyboard && away.keyboard });
      return;
    }
    this.#away = {
      end: temporary ? undefined : setTimeout(() => this.close(), IDLE_MS).unref(),
      keyboard: this.#focused,
    };
    this.#stage?.attach?.(undefined);
    this.#options.layout.unmount();
    this.#options.scope.requestRender();
  }

  get holdsEscape(): boolean {
    return !!(this.#above || this.#stage?.question || this.#stage?.holdsEscape);
  }

  async takesText(): Promise<boolean> {
    await this.#stage?.released;
    return this.holdsEscape || !!this.#stage?.editing;
  }

  /** Screen changes replace the picture slot, not the page, camera or stage. */
  moved(): void {
    if (!this.#item || this.#away) return;
    this.#stage?.attach?.(this.#options.scope.surface.screen);
    this.#placement = this.#options.layout.placement;
    this.#options.layout.mount(this, this.#placement, this.#focused);
    this.#changed();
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
    return this.#options.layout.dialogOpen;
  }

  canDock(): boolean {
    return this.#options.layout.canDock();
  }

  area(placement: Placement): Area {
    const { columns, rows } = this.#options.scope.surface.screen?.terminal ?? { columns: 80, rows: 24 };
    const width = placement === "side" ? this.#options.layout.width(columns) - 1 : columns;
    return { columns: width, rows: Math.max(1, rows - 2) };
  }

  /** Shows an item. `focus` also takes the keyboard; over the whole screen the viewer always has it. */
  show(view: View, options: { placement: Placement; focus: boolean }): void {
    // A click can arrive before the terminal has lent the replacement screen.
    if (this.#away) {
      this.#away.next = view;
      return;
    }
    this.#view = view;
    this.#enter(view.start);
    this.#options.layout.mount(this, options.placement, options.focus);
    this.#placement = this.#options.layout.placement;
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
    this.#pressed = undefined;
    this.#clearAbove();
    this.#stage?.dispose();
    this.#stage = undefined;
    this.#item = undefined;
    this.#view = undefined;
    this.#bars.clearNotice();
    this.#options.layout.unmount();
    this.#options.closed(dismissed);
    this.#options.scope.requestRender();
  }

  notice(text: string): void {
    if (this.isOpen) this.#bars.notice(text);
  }

  render(width: number): string[] {
    const screen = this.#options.scope.surface.screen;
    const stage = this.#stage;
    if (!screen || !stage || !this.#item || this.#away || width < 1) return [];
    const height = Math.max(1, screen.terminal.rows);
    const columns = width;
    const over = this.#aboveOf(stage);
    const above = over?.view.render(columns);
    if (height < FRAMED) return above ?? [...stage.render({ columns, rows: height })];
    // A question is answered before anything else is done here; only the way out stays.
    const isAsked = over?.asks !== undefined;
    const rows = stage.render({ columns, rows: height - 2 });
    const count = this.#view?.count() ?? 0;
    const { title, footer } = this.#bars.draw(columns, height, {
      title: this.#item.title,
      segments: this.#segments(stage).filter(({ rank }) => !isAsked || !rank),
      gallery: isAsked ? undefined : this.#gallery,
      status: stage.status(),
      selection: stage.selectionBar?.(columns),
      hints: hintsFor({
        stage,
        beside: this.placement === "side",
        key: this.#shortcut,
        focused: this.#hasKeyboard,
        pane: this.#options.scope.pane,
        count,
      }),
      focused: this.#hasKeyboard,
      more: isAsked ? undefined : () => this.more(),
    });
    const below = above ?? footer;
    this.#aboveFrom = height - below.length;
    return [title, ...Array.from({ length: height - 1 - below.length }, (_, index) => rows[index] ?? ""), ...below];
  }

  /** Every row is made from the current state, so nothing is kept here. */
  invalidate(): void {
    this.#options.invalidated();
  }

  handleInput(data: string): void {
    const stage = this.#stage;
    if (!stage) return;
    // Only a page wants to know that a key was let go.
    const above = this.#aboveOf(stage);
    const select = this.#options.scope.settings.get("keys.select");
    if (!above && stage.select && select && matchesKey(data, select as KeyId)) {
      if (!isKeyRelease(data) && !isKeyRepeat(data)) stage.select();
      return;
    }
    if (isKeyRelease(data)) {
      if (stage.takesKeys && !above) stage.key(data);
      return;
    }
    const place = this.#options.scope.settings.get("keys.place");
    if (place && matchesKey(data, place as KeyId)) this.#options.chat.move?.();
    else if (togglesViewer(data, this.#shortcut)) this.#options.chat.toggle();
    else if (above) {
      if (above.asks === undefined && matchesKey(data, "f1")) this.more();
      else above.view.handleInput(data);
    } else if (stage.holdsEscape && matchesKey(data, "escape")) {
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
    const { type } = event;
    const above = this.#aboveOf(stage);
    const goesOn = type === "drag" || type === "release";
    const onBar = event.y === 0 || event.y >= Math.min(this.#aboveFrom || event.height - 1, event.height - 1);
    if (type === "press") this.#pressed = onBar ? undefined : stage;
    if (goesOn ? this.#pressed !== stage : onBar || above) {
      if (above && event.y >= this.#aboveFrom)
        return above.view.handleMouse({ ...event, y: event.y - this.#aboveFrom }) ?? HANDLED;
      this.#bars.hover(event);
      if (type === "click" && event.button === "left") {
        const button = this.#bars.at(event.x, event.y);
        if (button) button();
        else if (above && above.asks === undefined) this.more();
      }
      return HANDLED;
    }
    // A pointer that moves without a button was let go of where nobody heard it.
    if (type === "release" || type === "move") this.#pressed = undefined;
    this.#bars.hover(undefined);
    const area = { columns: event.width, rows: event.height - 2 };
    const within = (at: number, size: number): number => Math.max(0, Math.min(size - 1, at));
    const place = { x: within(event.x, area.columns), y: within(event.y - 1, area.rows) };
    return stage.mouse({ ...event, ...place, width: area.columns, height: area.rows }, area) ?? HANDLED;
  }

  /** Gives the keyboard back to the chat; over the whole screen that closes the viewer. */
  leave(): void {
    this.#options.layout.leave();
  }

  step(by: number): void {
    const count = this.#view?.count() ?? 0;
    if (count > 1) this.jump((this.#index + by + count) % count);
  }

  jump(index: number): void {
    this.#view?.select(index, (item) => this.#go(item));
  }

  /** Shows everything the bars left out or shortened, or puts it away again. */
  more(): void {
    const stage = this.#stage;
    if (!stage || !this.#item || stage.question) return;
    const wasOpen = this.#above !== undefined;
    this.#clearAbove();
    if (wasOpen) return this.#changed();
    const said = this.#bars.last;
    const gallery = this.#gallery;
    const steps: Segment[] = gallery
      ? [
          { label: "›", name: "Next", key: "ctrl+n", run: () => gallery.step(1) },
          { label: "‹", name: "Previous", key: "ctrl+p", run: () => gallery.step(-1) },
        ]
      : [];
    const item = this.#item;
    const status = stage.status();
    const path = "path" in item && item.path ? displayPath(item.path) : undefined;
    const link = item.kind === "link" && !/^data:/i.test(item.href) ? item.href : undefined;
    const address = path ?? link;
    const above = everything(this.#ground, {
      about: [item.title, address && !status.includes(address) && address, status, said && `Last message: ${said}`]
        .filter(Boolean)
        .join("\n"),
      commands: [...steps, ...this.#segments(stage)],
      closed: () => {
        if (this.#above === above) this.#clearAbove();
        this.#changed();
      },
    });
    this.#above = above;
    this.#changed();
  }

  openOutside(): void {
    this.#external?.run();
  }

  togglePlacement(): void {
    if (this.#options.layout.toggle) return this.#options.layout.toggle();
    if (this.#placement === "full" && !this.canDock()) return;
    this.#options.layout.mount(this, this.#placement === "full" ? "side" : "full", true);
    this.#placement = this.#options.layout.placement;
    this.#changed();
  }

  /** Whether what the user types arrives here. */
  get #hasKeyboard(): boolean {
    return this.#options.scope.pane?.focused ?? this.#focused;
  }

  get #ground() {
    const { scope } = this.#options;
    return {
      look: () => scope.ctx.ui.theme,
      // The title stays where it is, as long as there is one.
      rows: () => {
        const rows = scope.surface.screen?.terminal.rows ?? FRAMED;
        return Math.max(1, rows < FRAMED ? rows : rows - 1);
      },
      redraw: () => this.#changed(),
    };
  }

  /** A question of the stage comes before everything else that stands over it, and goes with its answer. */
  #aboveOf(stage: Stage): Above | undefined {
    const { question } = stage;
    if (question?.text !== this.#above?.asks) {
      this.#clearAbove();
      if (question) this.#above = asked(this.#ground, question);
    }
    return this.#above;
  }

  #clearAbove(): void {
    const above = this.#above;
    this.#above = undefined;
    above?.dispose();
  }

  get #external(): StageButton | undefined {
    return this.#item && this.#options.external(this.#item);
  }

  get #shortcut(): string {
    return this.#options.scope.settings.get("keys.viewer");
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
    this.#clearAbove();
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

  get #gallery(): Gallery | undefined {
    const of = this.#view?.count() ?? 0;
    return of > 1 ? { at: this.#index + 1, of, step: (by) => this.step(by) } : undefined;
  }

  /** What can be done here. A button that has no room in the title is found behind "More", with its key. */
  #segments(stage: Stage): Segment[] {
    const { chat, scope } = this.#options;
    const external = this.#external;
    const isSide = this.#placement === "side";
    const full = isSide ? { label: "Full", name: "Over the whole screen" } : { label: "Side", name: "Beside the chat" };
    const place = scope.pane
      ? { label: "Dock", name: "Into Pi's own window" }
      : { label: "Pane", name: "Into a pane of its own" };
    return [
      ...stage.buttons.map((button) => ({ ...button, rank: 4 })),
      ...(stage.select
        ? [
            {
              label: stage.selecting ? "Done" : "Select",
              name: stage.selecting ? "Leave block selection" : "Select blocks",
              key: scope.settings.get("keys.select"),
              rank: 2,
              run: () => {
                if (!this.#hasKeyboard) this.#options.layout.focus();
                stage.select?.();
              },
            },
          ]
        : []),
      ...(isSide || this.canDock() ? [{ ...full, rank: 3, key: "alt+enter", run: () => this.togglePlacement() }] : []),
      ...(external ? [{ ...external, rank: 2, key: "ctrl+o" }] : []),
      ...(chat.move ? [{ ...place, rank: 1, key: scope.settings.get("keys.place"), run: chat.move }] : []),
      { label: CLOSE, ...(stage.takesKeys ? {} : { key: "q" }), run: () => this.close() },
    ];
  }
}
