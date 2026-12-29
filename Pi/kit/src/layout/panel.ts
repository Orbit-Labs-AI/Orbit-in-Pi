import { formatKey } from "../keys.ts";
import { plainLine } from "../text.ts";
import { cellWidth, clip, pad, shorten } from "./cells.ts";
import { Line, type Act } from "./line.ts";
import { List } from "./list.ts";
import type { Look } from "./look.ts";
import { pack } from "./pack.ts";
import { TITLE_FRAME, type Action, type View, type Views } from "./view.ts";

/** From here on blank rows set the text apart. */
const AIRY = 16;
const MORE = "More";
/** The most rows of actions. A low screen has no more than those without a rank need. */
const FOOTER = 3;
const BAR = 3;

interface PanelOptions<R> {
  readonly look: Look;
  /** For a screen to stay in: the key that closes its last view, which Escape then doesn't. */
  readonly quit?: string | undefined;
  close(result?: R): void;
  redraw(): void;
}

const NAMES: Readonly<Record<string, string>> = {
  escape: "Esc",
  enter: "Enter",
  space: "Space",
  pageUp: "PgUp",
  pageDown: "PgDn",
  home: "Home",
  end: "End",
};

/** A key as the user finds it on the keyboard. */
const nameOf = (key: string): string => NAMES[key] ?? (key.length === 1 ? key : formatKey(key));

const moreText = (count: number): string => ` ${MORE} ${count} `;

const packed = (actions: readonly Action[], width: number, rows: number) =>
  pack(actions, width, {
    width: ({ key, label }) => cellWidth([nameOf(key), label].filter(Boolean).join(" ")) + 2,
    more: (count) => cellWidth(moreText(count)),
    rows,
  });

export function titleRow(title: string, place: string, width: number, look: Look, isActive = true): Line {
  const room = width - TITLE_FRAME - (place ? cellWidth(place) + 3 : 0);
  const name = shorten(plainLine(title), Math.max(1, room));
  const rule = (cells: number): string => look.fg("borderMuted", "─".repeat(Math.max(0, cells)));
  const line = new Line(`${rule(1)} ${look.fg(isActive ? "accent" : "text", look.bold(name))} `);
  line.add(rule(room - cellWidth(name)));
  return place ? line.add(` ${look.fg("muted", place)} ${rule(2)}`) : line.add(rule(1));
}

/** Views one above the other, the last of them on the screen. Each action works by key, by click and from "More". */
export class Panel<R = void> implements Views {
  readonly #options: PanelOptions<R>;
  readonly #open: View[] = [];
  #lines: readonly Line[] = [];
  #buttons: ReadonlyMap<string, Act> = new Map();
  #focus: string | undefined;
  #hint = "";
  #isSettling = false;
  #closed = false;

  constructor(options: PanelOptions<R>) {
    this.#options = options;
  }

  get view(): View | undefined {
    return this.#open.at(-1);
  }

  /** A view that is open already stays where it is. */
  open(view: View, above?: View): void {
    if (this.#closed) return view.dispose?.();
    if (this.#open.includes(view)) return;
    if (above && this.#open.includes(above)) while (this.view !== above) this.#open.pop()?.dispose?.();
    this.#open.push(view);
    this.#changed();
  }

  back(): void {
    if (this.#open.length <= 1) return this.close();
    this.#open.pop()?.dispose?.();
    this.#changed();
  }

  close(result?: R): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#options.close(result);
    this.dispose();
  }

  dispose(): void {
    this.#closed = true;
    while (this.#open.length) this.#open.pop()?.dispose?.();
  }

  redraw(): void {
    if (!this.#closed) this.#options.redraw();
  }

  /** A key that is held down goes on moving and typing, but it runs no action. */
  press(key: string, text = "", isHeld = false): void {
    const { view } = this;
    if (!view) return;
    this.#hint = "";
    if (key === "tab" || key === "shift+tab") return void (view.press(key) || this.#turnTo(key === "tab" ? 1 : -1));
    const focus = this.#focus;
    const focused = this.#buttons.get(focus ?? "");
    this.#focus = undefined;
    const isTyped = view.typing && text !== "";
    const action = isTyped || key === "escape" ? undefined : view.actions.find((one) => one.key === key);
    if (isHeld && !isTyped && (focused || action || /^\d$/.test(key))) return;
    if (key === "enter" && focused) focused();
    else if (action) this.#run(action);
    else if (view.press(key, text)) return;
    else if (key === "down" || key === "up") {
      this.#focus = focus;
      this.#turnTo(key === "down" ? 1 : -1);
    } else if (key === this.#wayOut || key === "q" || (key === "left" && this.#open.length > 1)) this.back();
  }

  scroll(rows: number): void {
    this.#hint = "";
    this.view?.scroll(rows);
  }

  at(column: number, row: number): Act | undefined {
    const view = this.view;
    const act = this.#lines[row]?.at(column);
    if (!view || !act) return;
    return () => {
      if (view === this.view) act();
    };
  }

  draw(width: number, rows: number): string[] {
    const { view } = this;
    const { look } = this.#options;
    if (!view || width < 1 || rows < 1) return [];
    const air = rows >= AIRY ? 1 : 0;
    const bar = view.bar?.(width, air ? BAR : 1, look);
    // A view is drawn once, at its final height: what it has shown counts as read.
    const kept = this.#plan(this.#actions(view), width, air).rows.length;
    const body = view.draw(width, Math.max(1, rows - (bar?.length ?? 1) - 2 * air - kept), look);
    const actions = this.#actions(view);
    const plan = this.#plan(actions, width, air);
    const foot = this.#footer(view, plan.rows.length > kept ? packed(actions, width, kept) : plan);
    // What was drawn can change the actions, such as when the end is read: the next frame gives them their rows. Only
    // one more frame, as the room it changes can change them back.
    this.#isSettling = !this.#isSettling && plan.rows.length !== kept;
    if (this.#isSettling) queueMicrotask(() => this.redraw());
    const [above, between] = air ? [[new Line()], [foot[0]?.shadow() ?? new Line()]] : [[], []];
    const all = [
      ...(bar ?? [titleRow(view.title, this.#hint || view.place, width, look)]),
      ...above,
      ...body,
      ...between,
      ...foot,
    ];
    this.#lines = all.length > rows ? [...body, ...foot].slice(-rows) : all;
    return this.#lines.map(({ text }) => pad(clip(text, width), width));
  }

  get #wayOut(): string {
    return (this.#open.length > 1 ? undefined : this.#options.quit) ?? "escape";
  }

  #actions(view: View): readonly Action[] {
    const label = this.#open.length > 1 ? "back" : (view.leave ?? "close");
    const all =
      view.typing && this.#wayOut !== "escape"
        ? view.actions
        : [{ key: this.#wayOut, label, run: () => this.back() }, ...view.actions];
    return all.map((action) => ({ ...action, label: plainLine(action.label) }));
  }

  /** On a low screen the fewest in which nothing without a rank is hidden. */
  #plan(actions: readonly Action[], width: number, isAiry: number): ReturnType<typeof packed> {
    let most = isAiry ? FOOTER : 1;
    let plan = packed(actions, width, most);
    while (most < FOOTER && plan.hidden.some(({ rank }) => !rank)) plan = packed(actions, width, ++most);
    return plan;
  }

  #footer(view: View, { rows: shown, hidden }: ReturnType<typeof packed>): Line[] {
    const { look } = this.#options;
    const buttons = new Map<string, Act>();
    const button = (line: Line, key: string, text: string, act: Act): void => {
      buttons.set(key, act);
      line.add(this.#focus === key ? look.bg("selectedBg", text) : text, act);
    };
    const lines = shown.map((actions) => {
      const line = new Line(" ");
      for (const action of actions) {
        const { key, label, afterReading } = action;
        const waits = afterReading && view.unread;
        const name = look.fg(waits ? "dim" : "accent", nameOf(key));
        const words = label ? ` ${look.fg(waits ? "dim" : "muted", label)}` : "";
        button(line, key, ` ${name}${words} `, () => this.#run(action));
      }
      return line;
    });
    const last = lines.at(-1);
    if (hidden.length && last) button(last, MORE, look.fg("accent", moreText(hidden.length)), () => this.#more(view));
    this.#buttons = buttons;
    return lines;
  }

  /** Moves the focus through what is on the screen, for those who have no letters or no pointer at hand. */
  #turnTo(step: 1 | -1): void {
    const keys = [...this.#buttons.keys()];
    const at = this.#focus === undefined ? -1 : keys.indexOf(this.#focus);
    this.#focus = keys[at < 0 && step < 0 ? keys.length - 1 : (at + step + keys.length) % keys.length];
  }

  #run(action: Action): void {
    const waits = action.afterReading && this.view?.unread;
    this.#hint = waits ? "read on first" : "";
    if (!waits) action.run();
  }

  /** All that can be done here, one to a row: what the bar has no room for, and what each key is for. */
  #more(view: View): void {
    const actions = view.actions;
    const list = new List<Action>(this, {
      title: MORE,
      items: () => actions,
      id: ({ key, label }) => `${key} ${label}`,
      columns: [
        { head: "", min: 12, cell: ({ key, label }) => label || nameOf(key) },
        {
          head: "",
          cell: ({ key, label }) => (label ? nameOf(key) : ""),
          paint: (text) => this.#options.look.fg("accent", text),
        },
      ],
      empty: "Nothing to do here.",
      choose: {
        label: "do it",
        run: (action) => {
          this.back();
          this.#run(action);
        },
      },
    });
    this.open(list);
  }

  #changed(): void {
    this.#lines = [];
    this.#buttons = new Map();
    this.#focus = undefined;
    this.#hint = "";
    this.redraw();
  }
}
