import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  decodePrintableKey,
  isKeyRelease,
  isKeyRepeat,
  matchesKey,
  parseKey,
  type Component,
  type KeybindingsManager,
  type KeyId,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { isRecord } from "../json.ts";
import { plainLine } from "../text.ts";
import type { Act } from "./line.ts";
import type { Look } from "./look.ts";
import { Panel } from "./panel.ts";
import type { View } from "./view.ts";

type CustomOptions = NonNullable<Parameters<ExtensionUIContext["custom"]>[1]>;

interface ShowOptions {
  /** Closes the panel without an answer. */
  readonly signal?: AbortSignal | undefined;
  /** The shortcut that opened it: Pi hands it to the panel now, and it closes it again. */
  readonly closeKey?: string | undefined;
  readonly quit?: string | undefined;
  readonly look?: Look | undefined;
  /** For a question: Pi reports that it waits for the user. */
  readonly blocked?: CustomOptions["blocked"];
}

const BINDINGS = [
  ["tui.select.cancel", "escape"],
  ["tui.select.confirm", "enter"],
  ["tui.select.up", "up"],
  ["tui.select.down", "down"],
  ["tui.select.pageUp", "pageUp"],
  ["tui.select.pageDown", "pageDown"],
  ["tui.altScreen.top", "home"],
  ["tui.altScreen.bottom", "end"],
] as const;

/** `parseKey` misses what tmux sends for these; `matchesKey` knows it. */
const UNPARSED = ["home", "end"] as const;

/** With fewer rows than this a panel covers what stands below the input field too. */
const HIGH = 16;

interface Box {
  readonly component: Record<string, unknown>;
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly children: readonly unknown[];
  readonly scrollView?: unknown;
}

const isBox = (value: unknown): value is Box =>
  isRecord(value) && isRecord(value.component) && isRecord(value.rect) && Array.isArray(value.children);

const takesKeys = (component: unknown): boolean => isRecord(component) && typeof component.handleInput === "function";

/** Around the editor, or the dialog that has its place. */
function inputBox(box: unknown): Box | undefined {
  if (!isBox(box) || box.scrollView) return undefined;
  const inside = box.children.map(inputBox).find((found) => found !== undefined);
  const { children } = box.component;
  return inside ?? (Array.isArray(children) && children.some(takesKeys) ? box : undefined);
}

interface Place {
  readonly left: number;
  readonly width: number;
  readonly below: number;
}

/**
 * Where a panel stands: in the column of the input field, above the rows that follow it, so that what is beside and below
 * can still be read and clicked. Pi keeps its layout to itself: where it can't be read, a panel takes the whole screen.
 */
function placeOf(tui: TUI): Place {
  const { columns, rows } = tui.terminal;
  const frame: unknown = Reflect.get(tui, "currentLayout");
  const box = isRecord(frame) && frame.width === columns ? inputBox(frame.root) : undefined;
  if (!box || !isRecord(frame)) return { left: 0, width: columns, below: 0 };
  const { x, y, width, height } = box.rect;
  const below = Math.max(0, Number(frame.height) - y - height);
  return { left: x, width, below: rows - below < HIGH ? 0 : below };
}

/** What a key types; nothing for one that is no character. */
const typedBy = (data: string): string => decodePrintableKey(data) ?? (/[\x00-\x1f\x7f]/.test(data) ? "" : data);

type Shown = Pick<Panel, "draw" | "press" | "scroll" | "at"> & { close(): void };

/** What a panel stands on. */
interface Ground {
  /** The rows it may take at this width. */
  rows(width: number): number;
  redraw(): void;
  readonly keys: Pick<KeybindingsManager, "matches">;
  readonly closeKey?: string | undefined;
}

/** A panel as a component of a terminal interface: as wide as it is drawn, and never higher than its ground. */
export class PanelComponent implements Component {
  readonly #panel: Shown;
  readonly #ground: Ground;
  #pressed: Act | undefined;

  constructor(panel: Shown, ground: Ground) {
    this.#panel = panel;
    this.#ground = ground;
  }

  render(width: number): string[] {
    return this.#panel.draw(width, this.#ground.rows(width));
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (isKeyRelease(data)) return;
    const { closeKey } = this.#ground;
    if (closeKey && matchesKey(data, closeKey as KeyId)) return this.#panel.close();
    // Pasted text can be searched for, but it is never a key: it must not answer a question.
    const pasted = /^\x1b\[200~([^]*)\x1b\[201~$/.exec(data)?.[1];
    if (pasted !== undefined) this.#panel.press("", plainLine(pasted));
    else this.#panel.press(this.#keyOf(data), typedBy(data), isKeyRepeat(data));
    this.#ground.redraw();
  }

  #keyOf(data: string): string {
    // Escape leads away whatever else it was given to do.
    if (matchesKey(data, "escape")) return "escape";
    const bound = BINDINGS.find(([binding]) => this.#ground.keys.matches(data, binding))?.[1];
    return bound ?? parseKey(data) ?? UNPARSED.find((key) => matchesKey(data, key)) ?? typedBy(data);
  }

  handleMouse({ type, button, x, y, wheelDelta }: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (type === "wheel" && wheelDelta) {
      this.#panel.scroll(wheelDelta);
      return { handled: true, render: true };
    }
    if (button !== "left") return undefined;
    if (type === "press") {
      // What the finger went down on counts: the rows may have moved when it comes up.
      this.#pressed = this.#panel.at(x, y);
      return this.#pressed && { handled: true, render: false };
    }
    if (type !== "click" || !this.#pressed) return undefined;
    this.#pressed();
    this.#pressed = undefined;
    return { handled: true, render: true };
  }

  /** Pi calls this also when it replaces the session, and never settles what it was asked for then. */
  dispose(): void {
    this.#panel.close();
  }
}

/**
 * Shows a panel over Pi, at the bottom and as high as it needs, until the user leaves it, it is closed, or Pi takes it
 * away with its session. `first` gives the view it begins with, which may have opened another one already.
 */
export function showPanel<R = void>(
  ui: Pick<ExtensionUIContext, "custom">,
  first: (panel: Panel<R>, tui: TUI, keys: KeybindingsManager) => View,
  { signal, closeKey, quit, look, blocked }: ShowOptions = {},
): Promise<R | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  const { promise, resolve, reject } = Promise.withResolvers<R | undefined>();
  let place = (): Place => ({ left: 0, width: 0, below: 0 });
  const open = ui.custom<void>(
    (tui, theme, keys, done) => {
      place = () => placeOf(tui);
      const colors = look ?? { fg: theme.fg.bind(theme), bg: theme.bg.bind(theme), bold: theme.bold.bind(theme) };
      const panel = new Panel<R>({
        look: { ...colors, cursor: CURSOR_MARKER },
        quit,
        close: (result) => {
          resolve(result);
          done();
        },
        redraw: () => tui.requestRender(),
      });
      const abort = (): void => panel.close();
      signal?.addEventListener("abort", abort, { once: true });
      const forget = (): void => signal?.removeEventListener("abort", abort);
      void promise.then(forget, forget);
      panel.open(first(panel, tui, keys));
      const rows = (width: number): number => {
        const { below } = place();
        // Pi lays out the rest of the screen after this: where that has changed, the next frame follows it.
        queueMicrotask(() => {
          const next = place();
          if (next.below !== below || next.width !== width) tui.requestRender();
        });
        return tui.terminal.rows - below;
      };
      return new PanelComponent(panel, { rows, redraw: () => panel.redraw(), keys, closeKey });
    },
    {
      overlay: true,
      // Pi reads these for every frame.
      overlayOptions: {
        get width() {
          return place().width;
        },
        get margin() {
          const { left, below } = place();
          return { left, bottom: below };
        },
        maxHeight: "100%",
        anchor: "bottom-left",
      },
      ...(blocked ? { blocked } : {}),
    },
  );
  open.catch(reject);
  return promise;
}
