import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import {
  compositeTuiLine,
  Editor,
  getKeybindings,
  isKeyRepeat,
  matchesKey,
  truncateToWidth,
  TuiMainScreen,
  type Component,
  type Focusable,
  type Keybinding,
  type OverlayHandle,
  type OverlayOptions,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import type { ChatPlace } from "../host/selections.ts";
import { ID_PREFIX } from "../identity.ts";
import { formatKey } from "../kit/keys.ts";
import { cellWidth } from "../kit/layout/cells.ts";
import { Line } from "../kit/layout/line.ts";
import { gistOf, type Reply } from "./reply.ts";
import { rowBeside } from "./selection-bar.ts";

/** A comment that is being written: a new one, or that of a reply at the prompt, which has a number. */
export interface Draft extends Reply {
  readonly id?: number;
}

interface CommentBoxOptions {
  /** Where on the screen the passage stands that the box belongs to, or the prompt. */
  place(): ChatPlace | undefined;
  /** Takes the comment, or says in a few words why it cannot be taken. */
  save(draft: Draft): string | undefined;
  remove(draft: Draft): void;
  /** Goes to where the passage stands. */
  show(draft: Draft): void;
}

interface Button {
  readonly label: string;
  /** The key that does the same, as the user reads it. */
  readonly key: string;
  run(): void;
}

type Shown = Pick<OverlayHandle, "focus" | "getBounds" | "hide">;

const WIDGET = `${ID_PREFIX}.comment`;
const MAX_WIDTH = 60;
const PLACEHOLDER = "Your comment";

/** The key the user has for this, in the words of a keyboard: `Esc`, `Enter`, or `⌃↩` where that is set. */
function keyOf(action: Keybinding): string {
  const [key = ""] = getKeybindings().getKeys(action);
  return key.includes("+") ? formatKey(key) : formatKey(key, "linux");
}

/** Pi's editor without the lines above and below it, which are the frame of the box. */
class Field extends Editor {
  /** Rows that are scrolled out of it. */
  above = 0;
  below = 0;

  protected override renderTopBorder(_width: number, hidden: number): string {
    this.above = hidden;
    return "";
  }

  protected override renderBottomBorder(_width: number, hidden: number): string {
    this.below = hidden;
    return "";
  }
}

/**
 * The comment on a passage, in a small box beside it or above the prompt. It has the keyboard until it is closed, and gives
 * it back to whoever had it. Words that were written go only when the user has been told.
 */
export class CommentBox implements Component, Focusable {
  readonly #scope: SessionScope;
  readonly #options: CommentBoxOptions;
  #draft: Draft | undefined;
  #field: Field | undefined;
  #shown: Shown | undefined;
  #focused = false;
  #column = 0;
  /** The button that has the keyboard; the field has it at -1. */
  #button = -1;
  /** Ends the wait for a key to be let go. */
  #unlisten: (() => void) | undefined;
  #notice = "";
  /** The user knows that the next Escape discards what is written. */
  #warned = false;
  /** The frame as it was drawn last, with what a click there does, and the rows of both and the field. */
  #title = new Line();
  #buttons = new Line();
  #height = 0;

  constructor(scope: SessionScope, options: CommentBoxOptions) {
    this.#scope = scope;
    this.#options = options;
  }

  /** What it was opened for. */
  get draft(): Draft | undefined {
    return this.#draft;
  }

  /** What is written by now, when it would be lost with the box. */
  get unsaved(): Draft | undefined {
    const now = this.#current;
    return now?.comment === this.#draft?.comment ? undefined : now;
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(focused: boolean) {
    this.#focused = focused;
    if (this.#field) this.#field.focused = focused && this.#button < 0;
  }

  /** Opens for a comment, near this column. False when another one is being written, which stays. */
  open(draft: Draft, column = 0, initial = draft.comment): boolean {
    const { screen } = this.#scope.surface;
    if (!screen) return false;
    const same = this.#draft?.passages === draft.passages;
    if (same || this.unsaved) {
      if (!same) this.#warn();
      this.#shown?.focus();
      return same;
    }
    this.close();
    const field = new Field(screen, { borderColor: (text) => text, selectList: getSelectListTheme() }, { paddingX: 1 });
    field.setText(initial);
    field.onSubmit = (text) => {
      // Pi's editor is empty by now, and the comment may be refused.
      field.setText(text);
      this.#save();
    };
    this.#draft = draft;
    this.#field = field;
    this.#column = column;
    this.#button = -1;
    this.#hush();
    this.#shown = this.#show(screen);
    return true;
  }

  close(): void {
    const shown = this.#shown;
    this.#draft = this.#field = this.#shown = undefined;
    shown?.hide();
  }

  /** A press anywhere else closes it, unless that would lose what is written. */
  pressed(x: number, y: number): void {
    const bounds = this.#shown?.getBounds();
    if (!bounds) return;
    const { col, height, row, width } = bounds;
    if (x >= col && x < col + width && y >= row && y < row + height) return;
    if (this.unsaved) this.#warn();
    else this.close();
  }

  render(room: number): string[] {
    const { theme } = this.#scope.ctx.ui;
    const field = this.#field;
    if (!field) return [];
    const width = Math.min(room, MAX_WIDTH);
    const line = (text: string): string => theme.fg("accent", text);
    const rows = field.render(width - 2).slice(1, -1);
    if (!field.getText())
      rows[0] = compositeTuiLine(rows[0] ?? "", theme.fg("dim", PLACEHOLDER), 2, PLACEHOLDER.length, width - 2);
    this.#title = this.#drawTitle(width, field.above);
    this.#buttons = this.#drawButtons(width, field.below);
    this.#height = rows.length + 2;
    return [this.#title.text, ...rows.map((row) => line("│") + row + line("│")), this.#buttons.text];
  }

  invalidate(): void {
    this.#field?.invalidate();
  }

  handleInput(data: string): void {
    const { ui } = this.#scope.ctx;
    this.#press(data);
    if (this.#field) return;
    // Held down a little longer, the Enter that closed the box would send the prompt.
    this.#unlisten?.();
    this.#unlisten = ui.onTerminalInput((next) => {
      if (isKeyRepeat(next)) return { consume: true };
      this.#unlisten?.();
      return undefined;
    });
  }

  #press(data: string): void {
    const field = this.#field;
    if (!field) return;
    const keys = getKeybindings();
    if (keys.matches(data, "tui.select.cancel")) {
      // Somebody who holds Escape down has not read yet what the next one does.
      if (!isKeyRepeat(data)) this.#cancel();
      return;
    }
    const stops = [...this.#actions, { run: () => this.#go() }];
    if (this.#button >= 0 && (matchesKey(data, "enter") || matchesKey(data, "space"))) {
      if (!isKeyRepeat(data)) stops[this.#button]?.run();
      return;
    }
    this.#hush();
    const step = Number(matchesKey(data, "tab")) - Number(matchesKey(data, "shift+tab"));
    if (step) this.#button = ((this.#button + step + 2 + stops.length) % (stops.length + 1)) - 1;
    else {
      this.#button = -1;
      // The comment came into the field as a step of its own, which is not the user's to take back.
      if (!keys.matches(data, "tui.editor.undo") || this.unsaved) field.handleInput(data);
    }
    this.focused = this.#focused;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    // Pi makes a click of a press and a release in one cell; a drag selects text, as everywhere.
    if (event.type !== "click" || event.button !== "left") return undefined;
    const act = event.y === 0 ? this.#title.at(event.x) : event.y === this.#height - 1 && this.#buttons.at(event.x);
    if (act) {
      act();
      return { handled: true };
    }
    this.#button = -1;
    return this.#field?.handleMouse({ ...event, x: event.x - 1, width: Math.min(event.width, MAX_WIDTH) - 2 });
  }

  dispose(): void {
    this.#unlisten?.();
    this.close();
  }

  /** In fullscreen mode over the chat; in regular mode, where nothing may cover what scrolls, in rows above the prompt. */
  #show(screen: TUI): Shown {
    if (screen instanceof TuiMainScreen) {
      const before = screen.getFocusedComponent();
      const { ui } = this.#scope.ctx;
      ui.setWidget(WIDGET, () => this);
      screen.setFocus(this);
      return {
        focus: () => screen.setFocus(this),
        getBounds: () => undefined,
        hide: () => {
          if (screen.getFocusedComponent() === this) screen.setFocus(before);
          ui.setWidget(WIDGET, undefined);
        },
      };
    }
    const options: OverlayOptions = {};
    // Pi reads them for every frame, so the box follows its passage.
    Object.defineProperties(options, {
      row: { get: () => this.#row },
      col: { get: () => this.#left },
      width: { get: () => this.#width },
    });
    return screen.showOverlay(this, options);
  }

  get #row(): number {
    const place = this.#options.place();
    return place ? rowBeside(place, this.#height) : 0;
  }

  get #width(): number {
    const { left, right } = this.#options.place()?.chat ?? { left: 0, right: MAX_WIDTH };
    return Math.min(right - left, MAX_WIDTH);
  }

  get #left(): number {
    const { left, right } = this.#options.place()?.chat ?? { left: 0, right: MAX_WIDTH };
    return Math.max(left, Math.min(this.#column - 2, right - this.#width));
  }

  get #actions(): Button[] {
    const { id } = this.#draft ?? {};
    return [
      ...(id === undefined ? [] : [{ label: "Delete", key: "Tab", run: () => this.#remove() }]),
      { label: this.#warned ? "Discard" : "Cancel", key: keyOf("tui.select.cancel"), run: () => this.#cancel() },
      { label: "Save", key: keyOf("tui.input.submit"), run: () => this.#save() },
    ];
  }

  /** `╭ Reply #1 · “How it begins …” ────╮`; a click on it goes to the passage. */
  #drawTitle(width: number, above: number): Line {
    const { theme } = this.#scope.ctx.ui;
    const { id, passages } = this.#draft ?? {};
    const name = theme.fg("accent", theme.bold(id === undefined ? "Reply" : `Reply #${id}`));
    const count = passages && passages.length > 1 ? `${passages.length} passages · ` : "";
    const about = theme.fg("muted", ` · ${count}“${gistOf(passages?.[0].text ?? "")}”`);
    const more = above ? ` ↑ ${above} ` : "";
    const said = this.#notice ? theme.fg("warning", this.#notice) : name + about;
    const title = ` ${truncateToWidth(said, width - cellWidth(more) - 5, "…")} `;
    const row = new Line(theme.fg("accent", "╭"));
    row.add(this.#button === this.#actions.length ? theme.inverse(title) : title, () => this.#go());
    return row.add(theme.fg("accent", "─".repeat(Math.max(0, width - row.width - cellWidth(more) - 1)) + `${more}╮`));
  }

  /** `╰ Delete Tab ─── Cancel Esc ─ Save Enter ╯`; where not all of it fits, the keys go. */
  #drawButtons(width: number, below: number): Line {
    const { theme } = this.#scope.ctx.ui;
    const actions = this.#actions;
    // The two corners and at least one cell of line on either side of Cancel.
    const room = width - 4;
    const hints = actions.reduce((sum, { key, label }) => sum + label.length + key.length + 3, 0) <= room;
    const parts = actions.map(({ key, label, run }, index) => {
      const text = theme.fg("accent", label) + (hints ? theme.fg("muted", ` ${key}`) : "");
      return { run, text: index === this.#button ? theme.inverse(` ${text} `) : ` ${text} ` };
    });
    const free = width - 3 - parts.reduce((sum, { text }) => sum + cellWidth(text), 0);
    const more = below && free > 8 ? ` ↓ ${below} ` : "";
    const line = (cells: number, end = ""): string => theme.fg("accent", "─".repeat(Math.max(0, cells)) + end);
    const row = new Line(theme.fg("accent", "╰"));
    parts.forEach(({ run, text }, index) => {
      // What removes the reply stands apart from what keeps it.
      if (index === parts.length - 2) row.add(line(free - cellWidth(more), more));
      else if (index === parts.length - 1) row.add(line(1));
      row.add(text, run);
    });
    return row.add(theme.fg("accent", "╯"));
  }

  get #current(): Draft | undefined {
    return this.#draft && this.#field && { ...this.#draft, comment: this.#field.getExpandedText().trim() };
  }

  #save(): void {
    const draft = this.#current;
    if (!draft) return;
    const refusal = this.#options.save(draft);
    if (refusal) this.#notice = refusal;
    else this.close();
  }

  #remove(): void {
    const draft = this.#draft;
    this.close();
    if (draft) this.#options.remove(draft);
  }

  #go(): void {
    if (this.#draft) this.#options.show(this.#draft);
  }

  #cancel(): void {
    if (this.unsaved && !this.#warned) this.#warn();
    else this.close();
  }

  #warn(): void {
    // Said before written words would go. It fits into 32 columns.
    const cancel = this.#button === this.#actions.length - 2;
    const discard = `${keyOf("tui.select.cancel")} discards`;
    this.#notice = cancel ? discard : `${keyOf("tui.input.submit")} saves · ${discard}`;
    this.#warned = true;
    if (!cancel) {
      this.#button = -1;
      this.focused = this.#focused;
    }
    this.#scope.requestRender();
  }

  #hush(): void {
    this.#notice = "";
    this.#warned = false;
  }
}
