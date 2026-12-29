import type { Params } from "./chrome.ts";
import type { UserGestures } from "./gestures.ts";
import type { PageInput } from "./page-keys.ts";
import { AIM, RESELECT, type Hit } from "./page-script.ts";
import type { PageSession } from "./page-session.ts";

export interface Pointer {
  readonly x: number;
  readonly y: number;
  readonly modifiers: number;
}

interface PointerMove {
  readonly pointer: Pointer;
  readonly buttons: number;
}

/** What the user has in hand in a page: text, or whole blocks while they choose some. */
interface Chosen {
  readonly selecting: boolean;
  selection(): Promise<string>;
}

/** A press waits this long for a look at what it is on. */
const AIM_MS = 500;
const ALT = 1;
const SHIFT = 8;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref());

/** The user's mouse and keys in a page. What they are on decides what the page may do next, see UserGestures. */
export class PageControls {
  readonly #session: PageSession;
  readonly #gestures: UserGestures;
  readonly #activity: () => void;
  readonly #chosen: Chosen;
  #next: PointerMove | undefined;
  #moving: Promise<void> | undefined;
  #turn: { readonly pointer: Pointer; readonly x: number; readonly y: number } | undefined;
  #turning: Promise<void> | undefined;
  field = false;

  constructor(
    session: PageSession,
    gestures: UserGestures,
    activity: () => void = () => {},
    chosen: Chosen = { selecting: false, selection: async () => "" },
  ) {
    this.#chosen = chosen;
    this.#session = session;
    this.#gestures = gestures;
    this.#activity = activity;
  }

  /** Clicks and keys choose blocks of the page, which hears nothing of them. */
  get choosing(): boolean {
    return this.#chosen.selecting;
  }

  async bringToFront(): Promise<void> {
    await this.#session.callNow("Page.bringToFront");
  }

  /** Presses the primary button in the cell around the pointer; returns the point used, which the release needs too. */
  async press(pointer: Pointer, cell: { width: number; height: number }, count: number): Promise<Pointer> {
    if (this.choosing || pointer.modifiers === ALT) {
      // What lies there is meant, and not what one could operate beside it.
      this.#gestures.apart();
      await this.#mouse("mousePressed", pointer, { button: "left", buttons: 1, clickCount: 1 });
      return pointer;
    }
    // Looked up before the page hears of the press, so what it puts there in answer does not count.
    const hit = this.#session.inspect<Hit>(`(() => {
      const hit = ${AIM}(${pointer.x}, ${pointer.y}, ${cell.width}, ${cell.height});
      if (${count === 1 && !(pointer.modifiers & SHIFT)}) ${RESELECT}(hit.x, hit.y);
      return hit;
    })()`);
    this.#gestures.begin(hit.catch(() => ({ filled: false })));
    const { x, y } = await Promise.race([hit, pause(AIM_MS).then(() => pointer)]).catch(() => pointer);
    const at = { ...pointer, x, y };
    await this.#mouse("mousePressed", at, { button: "left", buttons: 1, clickCount: count });
    return at;
  }

  /** Lets go, after every move that is under way. What was dragged is moved over the target twice more: a drop needs that. */
  async release(pointer: Pointer, count: number, dragged = false): Promise<void> {
    if (this.choosing) this.#gestures.apart();
    else this.#gestures.goOn();
    this.#next = undefined;
    await this.#moving;
    if (dragged)
      for (const nudge of [1, 0]) await this.#send({ pointer: { ...pointer, x: pointer.x + nudge }, buttons: 1 });
    await this.#mouse("mouseReleased", pointer, { button: "left", buttons: 0, clickCount: count });
  }

  /** Moves the pointer. Only the latest position is sent when the page is slower than the hand. */
  move(pointer: Pointer, buttons: number): Promise<void> {
    this.#next = { pointer, buttons };
    this.#moving ??= this.#follow().finally(() => {
      this.#moving = undefined;
    });
    return this.#moving;
  }

  /**
   * Turns the wheel. What comes while Chrome is busy with the last turn is added up: two turns at once can leave it awake
   * for as long as the page is on show.
   */
  wheel(pointer: Pointer, deltaX: number, deltaY: number): Promise<void> {
    this.#gestures.touch();
    const { x, y } = this.#turn ?? { x: 0, y: 0 };
    this.#turn = { pointer, x: x + deltaX, y: y + deltaY };
    this.#turning ??= this.#scroll().finally(() => {
      this.#turning = undefined;
    });
    return this.#turning;
  }

  async input(value: PageInput): Promise<void> {
    this.#activity();
    if (this.choosing) this.#gestures.apart();
    else if (value.kind === "text" || value.event === "down")
      this.#gestures.begin(Promise.resolve({ filled: this.field }));
    else this.#gestures.touch();
    if (value.kind === "text") await this.#session.call("Input.insertText", { text: value.text });
    else await this.#session.call("Input.dispatchKeyEvent", keyEvent(value));
  }

  /** What is selected: in a document as its reader knows it, with lines and cells, or else the text of the page. */
  async selection(): Promise<string> {
    return this.#chosen.selection();
  }

  async #follow(): Promise<void> {
    while (this.#next) {
      const move: PointerMove = this.#next;
      this.#next = undefined;
      await this.#send(move);
    }
  }

  async #scroll(): Promise<void> {
    while (this.#turn) {
      const { pointer, x, y } = this.#turn;
      this.#turn = undefined;
      await this.#mouse("mouseWheel", pointer, { deltaX: x, deltaY: y });
    }
  }

  async #send({ buttons, pointer }: PointerMove): Promise<void> {
    await this.#mouse("mouseMoved", pointer, { button: buttons ? "left" : "none", buttons });
  }

  #mouse(type: string, { x, y, modifiers }: Pointer, more: Params): Promise<unknown> {
    this.#activity();
    return this.#session.call("Input.dispatchMouseEvent", { type, x, y, modifiers, ...more });
  }
}

function keyEvent({
  code,
  command,
  event,
  key,
  keyCode,
  modifiers,
  text,
}: Extract<PageInput, { kind: "key" }>): Params {
  // Without nativeVirtualKeyCode: with it Chrome makes a real macOS event of the key and hands it back to macOS when the
  // page has no use for it, and macOS answers every such key with its alert sound.
  const common = { key, code, modifiers, windowsVirtualKeyCode: keyCode };
  if (event === "up") return { type: "keyUp", ...common };
  return {
    type: text === undefined ? "rawKeyDown" : "keyDown",
    ...common,
    autoRepeat: event === "repeat",
    ...(text === undefined ? {} : { text, unmodifiedText: text }),
    ...(command ? { commands: [command] } : {}),
  };
}
