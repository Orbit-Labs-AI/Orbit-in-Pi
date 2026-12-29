import {
  isKeyRelease,
  isKeyRepeat,
  matchesKey,
  TuiAltScreen,
  stripTerminalSequences,
  type Component,
  type OverlayHandle,
  type OverlayOptions,
} from "@earendil-works/pi-tui";
import { BlockSet } from "../documents/page/block-set.mjs";
import type { Mark } from "../host/chat-marks.ts";
import type { SessionScope } from "../host/scope.ts";
import { chatArea, type DrawnScreen, type Layout, type CellPlace } from "../host/selected-rows.ts";
import type { MouseReport } from "../host/selections.ts";
import type { Line } from "../kit/layout/line.ts";
import { errorMessage } from "../kit/text.ts";
import type { AnswerBlock } from "./answer-view.ts";
import { BlockBar } from "./block-bar.ts";
import type { ChatPassages } from "./chat-passages.ts";
import { replyFrom, type Passage, type Reply } from "./reply.ts";

interface Actions {
  writing(): boolean;
  focus(): void;
  reply(): void;
  aside(): void;
  readonly side: string;
}
const MOTION = 32,
  ALT = 8;
const direction = ["up", "down", "left", "right"] as const;

/** A set stays with this chat. Its actions and its keyboard are present only while the mode is on. */
export class ChatSelection implements Component {
  readonly #scope: SessionScope;
  readonly #passages: ChatPassages;
  readonly #actions: Actions;
  readonly #set: BlockSet<AnswerBlock, CellPlace>;
  #overlay: OverlayHandle | undefined;
  #unlisten: (() => void) | undefined;
  #added: Passage[] = [];
  readonly #bar: BlockBar;
  #line: Line | undefined;
  #consumeRelease = false;
  #edge: ReturnType<typeof setInterval> | undefined;
  #point: MouseReport | undefined;
  #direction = 0;
  #draft: Reply["passages"] | undefined;

  constructor(scope: SessionScope, passages: ChatPassages, actions: Actions) {
    this.#scope = scope;
    this.#passages = passages;
    this.#actions = actions;
    this.#set = new BlockSet(passages.blocks);
    this.#bar = new BlockBar({
      ...actions,
      copy: () => this.#copy(),
      clear: () => this.#clear(),
      done: () => this.close(),
    });
  }
  get active() {
    return !!this.#overlay;
  }
  get #area() {
    const screen = this.#scope.surface.screen;
    return screen && chatArea(screen as DrawnScreen);
  }
  get #count() {
    return this.#set.chosen.length + this.#added.length;
  }
  get #blocked() {
    const screen = this.#scope.surface.screen;
    const check = screen && Reflect.get(screen, "isOverlayFocused");
    return (
      !this.#scope.enabled ||
      !screen ||
      this.#actions.writing() ||
      (typeof check === "function" && check.call(screen) === true)
    );
  }

  open(pointer?: MouseReport): void {
    const screen = this.#scope.surface.screen;
    const area = this.#area;
    if (this.active || !screen || !area || this.#blocked) return;
    const { blocks } = this.#passages;
    if (blocks.isEmpty)
      return this.#scope.notify(
        "There is no answer to choose from yet. In an open document, click Select in its title.",
      );
    this.#actions.focus();
    const added = this.#passages.take();
    if (added) this.#added.push(added);
    const { view, rect } = area;
    const here =
      pointer &&
      pointer.x >= rect.x &&
      pointer.x < rect.x + rect.width &&
      pointer.y >= rect.y &&
      pointer.y < rect.y + rect.height
        ? blocks.at({ row: view.scrollTop + pointer.y - rect.y, column: pointer.x - rect.x })
        : undefined;
    this.#set.goTo(here ?? blocks.first(view.scrollTop, rect.height));
    const options: OverlayOptions = {
      nonCapturing: true,
      visible: () => this.#scope.enabled && !this.#actions.writing() && !!this.#area,
    };
    Object.defineProperties(options, {
      row: {
        get: () => {
          const area = this.#area;
          if (!area) return 0;
          const { content, rect, view } = area;
          const bottom = rect.height - 1;
          for (let offset = bottom; offset >= 0; offset--) {
            const text = content?.[offset + view.scrollTop];
            if (!text || !stripTerminalSequences(text).trim()) return rect.y + offset;
          }
          const cursor = this.#set.cursor;
          const overLast = cursor && cursor.text.top + cursor.part.first - view.scrollTop === bottom;
          return rect.y + (overLast ? 0 : bottom);
        },
      },
      col: { get: () => this.#area?.rect.x ?? 0 },
      width: { get: () => this.#area?.rect.width ?? 1 },
    });
    this.#overlay = screen.showOverlay(this, options);
    this.#unlisten = this.#scope.ctx.ui.onTerminalInput((data) => (this.#key(data) ? { consume: true } : undefined));
    this.#scope.requestRender();
  }

  close(): void {
    this.#stop();
    this.#set.cancel();
    this.#unlisten?.();
    this.#unlisten = undefined;
    this.#overlay?.hide();
    this.#overlay = undefined;
    this.#bar.blur();
    this.#scope.requestRender();
  }

  dispose(): void {
    this.close();
    this.#clear();
  }

  #clear(): void {
    this.#added = [];
    this.#set.clear();
    this.#draft = undefined;
    this.#scope.requestRender();
  }

  saved(reply: Reply): void {
    if (this.#draft === reply.passages) {
      this.#clear();
      this.close();
    }
  }
  reply(): Reply | undefined {
    if (!this.#count && this.#set.cursor) this.#set.toggle();
    const selected = this.#set.chosen.map(({ block }) => this.#passages.blocks.quote(block));
    const reply = replyFrom({ passages: [...this.#added, ...selected] });
    if (!reply) {
      this.#scope.notify(
        this.#count ? "A block changed or has no words. Clear it and choose again." : "Choose a block first.",
      );
      return;
    }
    this.#draft = reply.passages;
    return reply;
  }

  marks(layout: Layout): Mark[] {
    if (!this.active || this.#actions.writing()) return [];
    const found: Mark[] = this.#added.flatMap(({ source: { anchor } }) => {
      const mark = anchor && this.#passages.find(anchor, layout);
      return mark ? [{ spans: mark.spans, label: "" }] : [];
    });
    const mark = (block: AnswerBlock, outline = false) => {
      const spans = this.#passages.blocks.spans(block, layout);
      if (spans.length) found.push({ spans, label: "", outline });
    };
    for (const { block } of this.#set.chosen) mark(block);
    if (this.#set.cursor) mark(this.#set.cursor, true);
    return found;
  }

  pointer(event: MouseReport): boolean {
    const { button, release, x, y } = event;
    const move = (button & MOTION) !== 0;
    const press = !move && !release;
    if (release && this.#consumeRelease) {
      this.#consumeRelease = false;
      return true;
    }
    if (press) this.#consumeRelease = false;
    const alt = press && (button & ALT) !== 0;
    if ((!this.active && !alt) || this.#blocked) return false;
    const area = this.#area;
    if (!area) return false;
    const { rect, view } = area;
    const inside = y >= rect.y && y < rect.y + rect.height && x >= rect.x && x < rect.x + rect.width;
    let held = this.#set.dragging;
    if (press) {
      this.#stop();
      this.#set.cancel();
      held = false;
      if (!inside) {
        this.close();
        return false;
      }
      if ((button & 3) !== 0) return false;
    }
    if (!held && !inside) return false;
    const row = Math.min(rect.height - 1, Math.max(0, y - rect.y));
    const point = { row: view.scrollTop + row, column: x - rect.x };
    if (!this.active) {
      if (!this.#passages.blocks.at(point)) return false;
      this.open();
      if (!this.active) return false;
    } else if (!held && y === this.#overlay?.getBounds()?.row) {
      if (press) {
        this.#consumeRelease = true;
        this.#line?.at(point.column)?.();
      }
      return true;
    }
    if (press) {
      this.#bar.blur();
      this.#set.press(point);
    } else if (release) {
      this.#stop();
      this.#set.release(point);
    } else {
      if (held) this.#scroll(event, row === 0 ? -1 : row >= rect.height - 1 ? 1 : 0);
      if (!this.#set.hover(point)) return true;
    }
    this.#scope.requestRender();
    return true;
  }

  #stop(): void {
    clearInterval(this.#edge);
    this.#edge = this.#point = undefined;
  }
  #scroll(event: MouseReport, by: number): void {
    if (!by) return this.#stop();
    if (by !== this.#direction) this.#stop();
    this.#direction = by;
    this.#point = event;
    this.#edge ??= setInterval(() => {
      const view = this.#area?.view;
      if (!view || !this.#point || this.#blocked || !this.#set.dragging) return this.#stop();
      const before = view.scrollTop;
      view.scrollTo(before + by);
      if (before === view.scrollTop) return this.#stop();
      this.pointer(this.#point);
      this.#scope.requestRender();
    }, 70);
  }

  #key(data: string): boolean {
    if (data === "\x1b[O") {
      this.#stop();
      if (this.#set.cancel()) this.#scope.requestRender();
      return false;
    }
    const screen = this.#scope.surface.screen;
    if (
      this.#blocked ||
      isKeyRelease(data) ||
      !(screen instanceof TuiAltScreen) ||
      screen.getFocusedComponent()?.capturesViewportInput
    )
      return false;
    const way = direction.find((one) => matchesKey(data, one) || matchesKey(data, `shift+${one}`));
    if (matchesKey(data, "escape")) {
      this.#stop();
      if (!this.#set.cancel()) this.close();
    } else if (way) {
      this.#bar.blur();
      this.#set.move(way, !matchesKey(data, way));
      const area = this.#area;
      const cursor = this.#set.cursor;
      if (area && cursor) {
        const { view, rect } = area;
        const row = this.#passages.blocks.spans(cursor)[0]?.row;
        if (row !== undefined && (row < view.scrollTop || row >= view.scrollTop + rect.height - 1))
          view.scrollTo(Math.max(0, row - 1));
      }
    } else if (!this.#bar.key(data)) {
      if (!matchesKey(data, "space")) return false;
      if (!isKeyRepeat(data)) this.#set.toggle();
    }
    this.#scope.requestRender();
    return true;
  }

  #copy(): void {
    if (!this.#count && this.#set.cursor) this.#set.toggle();
    const words = [
      ...this.#added.map(({ text }) => text),
      ...this.#set.chosen.map(({ block }) => this.#passages.blocks.words(block)),
    ];
    if (!words.length || words.some((one) => !one.trim()))
      return this.#scope.notify("Choose blocks with text to copy.");
    void this.#scope
      .copy(words.join("\n\n"))
      .catch((error: unknown) => this.#scope.notify(errorMessage(error), "warning"));
    this.#scope.requestRender();
  }

  render(width: number): string[] {
    const { theme } = this.#scope.ctx.ui;
    const { cursor } = this.#set;
    const name = cursor ? this.#passages.blocks.name(cursor) : "Click a block, or drag over several";
    this.#line = this.#bar.draw(width, theme, { count: this.#count, unit: "block", name });
    return [theme.bg("selectedBg", this.#line.text)];
  }
  invalidate(): void {}
}
