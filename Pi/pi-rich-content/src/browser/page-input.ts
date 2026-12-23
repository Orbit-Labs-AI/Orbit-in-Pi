import type { Params } from "./chrome.ts";
import type { UserGestures } from "./gestures.ts";
import type { PageInput } from "./page-keys.ts";
import { AIM, SELECTION, type Hit } from "./page-script.ts";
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

/** A press waits this long for a look at what it is on. */
const AIM_MS = 500;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref());

/** The user's mouse and keys in a page. What they are on decides what the page may do next, see UserGestures. */
export class PageControls {
  readonly #session: PageSession;
  readonly #gestures: UserGestures;
  #next: PointerMove | undefined;
  #moving: Promise<void> | undefined;
  field = false;

  constructor(session: PageSession, gestures: UserGestures) {
    this.#session = session;
    this.#gestures = gestures;
  }

  /** Presses the primary button in the cell around the pointer; returns the point used, which the release needs too. */
  async press(pointer: Pointer, cell: { width: number; height: number }, count: number): Promise<Pointer> {
    // Looked up before the page hears of the press, so what it puts there in answer does not count.
    const hit = this.#session.inspect<Hit>(`${AIM}(${pointer.x}, ${pointer.y}, ${cell.width}, ${cell.height})`);
    this.#gestures.begin(hit.catch(() => ({ filled: false })));
    const { x, y } = await Promise.race([hit, pause(AIM_MS).then(() => pointer)]).catch(() => pointer);
    const at = { ...pointer, x, y };
    await this.#mouse("mousePressed", at, { button: "left", buttons: 1, clickCount: count });
    return at;
  }

  /** Lets go, after every move that is under way. What was dragged is moved over the target twice more: a drop needs that. */
  async release(pointer: Pointer, count: number, dragged = false): Promise<void> {
    this.#gestures.goOn();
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

  async wheel(pointer: Pointer, deltaX: number, deltaY: number): Promise<void> {
    this.#gestures.touch();
    await this.#mouse("mouseWheel", pointer, { deltaX, deltaY });
  }

  async input(value: PageInput): Promise<void> {
    if (value.kind === "text" || value.event === "down") this.#gestures.begin(Promise.resolve({ filled: this.field }));
    else this.#gestures.touch();
    if (value.kind === "text") await this.#session.call("Input.insertText", { text: value.text });
    else await this.#session.call("Input.dispatchKeyEvent", keyEvent(value));
  }

  /** What is selected: in a document as its reader knows it, with lines and cells, or else the text of the page. */
  async selection(): Promise<string> {
    const own = await this.#session.evaluate<unknown>("globalThis.documentSelection?.()", 1000);
    return typeof own === "string" ? own : this.#session.inspect<string>(SELECTION, 1000);
  }

  async #follow(): Promise<void> {
    while (this.#next) {
      const move: PointerMove = this.#next;
      this.#next = undefined;
      await this.#send(move);
    }
  }

  async #send({ buttons, pointer }: PointerMove): Promise<void> {
    await this.#mouse("mouseMoved", pointer, { button: buttons ? "left" : "none", buttons });
  }

  #mouse(type: string, { x, y, modifiers }: Pointer, more: Params): Promise<unknown> {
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
