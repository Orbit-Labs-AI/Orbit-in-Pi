import { randomInt } from "node:crypto";
import type { MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { MathRequest } from "../pictures/math-cache.ts";
import { unfolded } from "../terminal/kitty-wire.ts";
import { imageIdAt } from "../terminal/kitty.ts";
import { paintRows, sampleBackground } from "./background.ts";
import { BlockRenderer } from "./block-renderer.ts";
import { numberEquations } from "./equation-numbers.ts";
import { FormulaRenderer } from "./formula-renderer.ts";
import { InlineRenderer } from "./inline-renderer.ts";
import { clampRows, type Paint, type Token } from "./layout.ts";
import { bindMarkdown, checkMarkdown } from "./markdown-hooks.ts";
import {
  createFrame,
  type AdapterOptions,
  type Frame,
  type NativeMarkdown,
  type NativeMethods,
  type RenderHost,
  type Surface,
  type Tui,
} from "./render-frame.ts";
import { Repaints } from "./repaints.ts";
import { CopyRoles } from "./selection.ts";

type TrackedComponent = WeakKey;
interface Environment {
  surface: string | undefined;
  columns: number | undefined;
  widthPx: number;
  heightPx: number;
  images: string | null;
  colors: string;
  foreground: string;
}

interface RenderedRows {
  frame: Frame;
  native: readonly string[];
  cached: readonly string[] | undefined;
  width: number;
  rows: readonly string[];
}

const PLAIN_CONTEXT: MarkdownTransformContext = { messageType: "assistant", isStreaming: false, availableWidth: 0 };
/** Past this many copy roles, a streaming answer is drawn from scratch once instead of growing its list further. */
const MAX_COPY_ROLES = 20_000;
const MERMAID = /mermaid/i;
/** The language of a fence, up to the middle of the word. */
const FENCED_MERMAID = /((?:`{3}|~{3})[ \t]*mer)(?=maid)/gi;
/** Splits that word. Digits come through whatever a transformer does to a text. */
const SPLIT = String(randomInt(2 ** 40, 2 ** 47));

class MarkdownAdapter {
  readonly #tui: Tui;
  readonly #options: AdapterOptions;
  readonly #hooks: ReturnType<typeof bindMarkdown>;
  readonly #native: NativeMethods;
  readonly #repaints = new Repaints<NativeMarkdown, MathRequest>();
  #stream?: { owner: WeakRef<NativeMarkdown>; blocks?: object; lexed?: object };
  readonly #frames = new WeakMap<NativeMarkdown, Frame>();
  readonly #rendered = new WeakMap<NativeMarkdown, RenderedRows>();
  readonly #copyRoles: CopyRoles;
  readonly #formulas: FormulaRenderer;
  readonly #inline: InlineRenderer;
  readonly #blocks: BlockRenderer;
  readonly #drafts = new WeakSet<TrackedComponent>();
  readonly #inputs = new WeakSet<TrackedComponent>();
  #current: Frame | undefined;
  /** Every answer is laid out again with the next one, and pictures that nobody asks for then are dropped. */
  #generation = 0;
  #styledSince = 0;
  #renewed = 0;
  #bypass = 0;
  #disposed = false;
  #warned = false;
  #draftSignature = "";
  #inputWaits = false;
  #environment: Environment | undefined;
  #drawing = false;

  constructor(tui: Tui, options: AdapterOptions) {
    this.#tui = tui;
    this.#options = options;
    this.#copyRoles = new CopyRoles(tui);
    this.#hooks = bindMarkdown(tui, options, this.#copyRoles, {
      active: () => !this.#disposed && this.#bypass === 0,
      invalidated: (component) => this.#endStream(component),
      render: (component, width) => this.#render(component, width),
      token: (component, token, width, next, style) => this.#renderToken(component, token, width, next, style),
      inline: (component, tokens, style) => this.#inline.render(component, tokens, style),
      click: (component, event) => this.#click(component, event),
    });
    this.#native = this.#hooks.native;
    const { visual } = options;
    const noted: typeof visual =
      visual &&
      ((source, width, scope, ...rest) => {
        if (this.#current) this.#current.room = { scope, rows: options.visualRows?.(scope) };
        return visual(source, width, scope, ...rest);
      });
    const host: RenderHost = {
      tui,
      options: { ...options, visual: noted },
      native: this.#native,
      frameOf: (component) => this.#frames.get(component),
      wait: (component, picture) => this.#wait(component, picture),
      paint: (component) => this.#paint(component),
    };
    this.#formulas = new FormulaRenderer(host, this.#copyRoles, () => !this.#disposed);
    this.#inline = new InlineRenderer(host, this.#formulas);
    this.#blocks = new BlockRenderer(host, this.#formulas);
  }

  #click(component: NativeMarkdown, event: TuiMouseEvent): boolean {
    const row = this.#rendered.get(component)?.rows[event.y];
    const color = row === undefined ? undefined : imageIdAt(row, event.x, (text) => this.#tui.visibleWidth(text));
    return color !== undefined && this.#options.openVisual?.(color) === true;
  }

  transform(markdown: string, context: MarkdownTransformContext): string {
    const frame = this.#current;
    if (!frame) return markdown;
    frame.context = context;
    // Pi keeps the blocks it drew while the answer streamed. Diagrams, pictures and text formulas wait for the end of
    // the stream, so its last render draws every block once more.
    if (!context.isStreaming && this.#rendered.get(frame.component)?.frame.context?.isStreaming) {
      frame.component.blocks = undefined;
      frame.copyRoles = [];
    }
    return markdown;
  }

  #endStream(component: NativeMarkdown): void {
    if (this.#stream?.owner.deref() === component) this.#stream = undefined;
  }

  invalidate(resized = false): void {
    this.#stream = undefined;
    this.#end();
    // Every answer is laid out anew and asks again; nobody waits for the pictures of the old color or width.
    this.#repaints.forget();
    this.#generation++;
    if (!resized) this.#styledSince = this.#generation;
  }

  epoch(): number {
    this.#begin();
    return this.#generation;
  }

  refreshWaiting(): number {
    this.#end();
    const { math } = this.#options;
    const visible = (component: NativeMarkdown) => this.#options.visible?.(component) ?? false;
    return this.#repaints.refresh(
      this.#native.invalidate,
      (picture, component) => math(picture, () => visible(component), true) === "waiting",
      (component) => visible(component) || this.#frames.get(component)?.context?.isStreaming === true,
    );
  }

  useDraft(component: TrackedComponent): void {
    this.#drafts.add(component);
  }

  useInput(component: TrackedComponent): void {
    this.#inputs.add(component);
  }

  renderInput(draw: () => { lines: string[]; provisional: boolean }): { lines: string[]; provisional: boolean } {
    this.#inputWaits = false;
    const { lines, provisional } = draw();
    return { lines, provisional: provisional || this.#inputWaits };
  }

  retainInput(rows: readonly string[]): void {
    this.#formulas.retainInput(rows);
  }

  clearInput(): void {
    this.#formulas.resetInput();
    this.#options.clearVisual?.("input");
  }

  clearDraft(): void {
    this.#formulas.resetDraft();
    this.#draftSignature = "";
    this.#options.clearVisual?.("draft");
  }

  attachTerminal(terminal: { write(text: string): void }): void {
    this.#formulas.attach(terminal);
  }

  readonly mathStatus = (): ReturnType<FormulaRenderer["status"]> => this.#formulas.status();

  clearImages(): void {
    this.#environmentChanged();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stream = undefined;
    this.#formulas.dispose();
    this.#repaints.clear(this.#native.invalidate);
    this.#hooks.dispose();
    this.#blocks.dispose();
  }

  #wait(component: NativeMarkdown, picture?: MathRequest): void {
    if (this.#inputs.has(component)) {
      this.#inputWaits = true;
      return;
    }
    this.#repaints.wait(component, picture);
  }

  #paint(component: NativeMarkdown): Paint {
    const frame = this.#frames.get(component);
    return {
      border: component.theme.codeBlockBorder,
      background: frame?.colored ? (text: string) => text : (this.#options.background ?? ((text: string) => text)),
      open: this.#options.frames?.() === "open",
      roles: frame?.copyRoles,
    };
  }

  /**
   * Pi's own transformer comes before ours and draws diagrams as text. For that it reads the whole answer in each frame,
   * as soon as the word is in it. So a fence hides the word until the transformers are done. Source, tokens, stored
   * options and messages stay unchanged.
   */
  #nativeRender(component: NativeMarkdown, width: number): readonly string[] {
    const saved = component.options;
    const savedTransform = saved.transform;
    if (
      !savedTransform ||
      !this.#options.visual ||
      !MERMAID.test(component.text) ||
      this.#options.diagrams?.() === false
    ) {
      return this.#native.render.call(component, width);
    }
    const wrapped = {
      ...saved,
      transform: (text: string, columns: number) =>
        savedTransform(
          text.replace(FENCED_MERMAID, (start) => start + SPLIT),
          columns,
        ).replaceAll(SPLIT, ""),
    };
    component.options = wrapped;
    try {
      return this.#native.render.call(component, width);
    } finally {
      if (component.options === wrapped) component.options = saved;
    }
  }

  #render(component: NativeMarkdown, width: number): readonly string[] {
    if (!this.#options.enabled() || this.#options.printingTranscript?.()) return this.#renderDisabled(component, width);
    this.#begin();
    const unchanged = this.#unchangedRows(component, width);
    if (unchanged) return unchanged;
    // The input field is also laid out for a key, when nobody asks for the pictures of the chat.
    if (this.#renewed !== this.#generation && !this.#inputs.has(component)) this.#renew();
    this.#repaints.track(component);
    const ownSurface = sampleBackground(component.defaultTextStyle?.bgColor);
    const frame = this.#frameFor(component, width, ownSurface);
    this.#current = frame;
    try {
      return this.#renderFrame(component, frame, width, ownSurface);
    } catch {
      return this.#recover(component, width, ownSurface);
    } finally {
      this.#current = undefined;
    }
  }

  /** The rows returned last, while Pi keeps its own for this text and width and the component sits on the same surface. */
  #unchangedRows(component: NativeMarkdown, width: number): readonly string[] | undefined {
    const last = this.#rendered.get(component);
    if (
      !last ||
      last.width !== width ||
      last.cached !== component.cachedLines ||
      !last.cached ||
      component.cachedText !== component.text
    )
      return undefined;
    const { frame, rows } = last;
    return this.#upToDate(frame) &&
      frame.parent === this.#hooks.surfaces.current &&
      frame.inBox === this.#hooks.surfaces.nested
      ? rows
      : undefined;
  }

  /** Text follows only the width, which Pi compares itself; diagrams and pictures also the height of the screen. */
  #upToDate({ generation, room }: Frame): boolean {
    return generation === this.#generation && (!room || room.rows === this.#options.visualRows?.(room.scope));
  }

  #renderDisabled(component: NativeMarkdown, width: number): readonly string[] {
    if (this.#frames.has(component)) {
      this.#native.invalidate.call(component);
      this.#frames.delete(component);
      this.#rendered.delete(component);
    }
    return this.#native.render.call(component, width);
  }

  /**
   * Pi draws all answers of a frame in one go, in which nothing around them changes: so it is looked at once, by the
   * first of them, and not by each of a thousand.
   */
  #begin(): void {
    if (this.#drawing) return;
    this.#refreshEnvironment();
    this.#drawing = true;
    this.#options.drawing?.(true);
    queueMicrotask(() => this.#end());
  }

  #end(): void {
    this.#drawing = false;
    this.#options.drawing?.(false);
    this.#formulas.drawn();
  }

  // Another width preserves usable rasters. A changed surface, cell size or color invalidates them.
  #refreshEnvironment(): void {
    const tui = this.#tui,
      options = this.#options,
      last = this.#environment;
    const { widthPx, heightPx } = tui.getCellDimensions();
    const now: Environment = {
      surface: options.surface?.(),
      columns: options.columns?.(),
      widthPx,
      heightPx,
      images: tui.getCapabilities().images,
      colors: tui.getTerminalColorMode(),
      foreground: options.foreground(PLAIN_CONTEXT),
    };
    const changed = (Object.keys(now) as (keyof Environment)[]).filter((key) => now[key] !== last?.[key]);
    if (last && !changed.length) return;
    this.#environment = now;
    this.#environmentChanged(last !== undefined && changed.every((key) => key === "columns"));
  }

  #environmentChanged(resized = false): void {
    if (!resized) this.#formulas.reset();
    this.invalidate(resized);
    this.#options.environmentChanged?.();
  }

  #renew(): void {
    this.#renewed = this.#generation;
    this.#formulas.renew();
    this.#options.renewed?.();
  }

  #refreshDraft(component: NativeMarkdown, width: number): void {
    const signature = `${width}:${component.text}`;
    if (signature === this.#draftSignature) return;
    this.#draftSignature = signature;
    this.#formulas.resetDraft();
    this.#native.invalidate.call(component);
  }

  #frameFor(component: NativeMarkdown, width: number, ownSurface: Surface): Frame {
    const input = this.#inputs.has(component);
    const draft = input || this.#drafts.has(component);
    if (draft && !input) this.#refreshDraft(component, width);
    const parent = this.#hooks.surfaces.current,
      inBox = this.#hooks.surfaces.nested;
    const surfaceKey = JSON.stringify([ownSurface?.sample, parent?.sample, inBox]);
    const last = this.#frames.get(component);
    const same = last?.surfaceKey === surfaceKey;
    const current = same && this.#upToDate(last) ? last : undefined;
    if (!current) {
      // Pi wraps again at another width but keeps the colors of code. At the same width it would skip the pictures too.
      if (!same || last.generation < this.#styledSince || this.#rendered.get(component)?.width === width)
        this.#native.invalidate.call(component);
    } else if (component.cachedLines && component.cachedText === component.text && component.cachedWidth === width) {
      current.parent = parent;
      return current;
    }
    const created = createFrame(component, width, { draft, input, generation: this.#generation, surfaceKey, inBox }, [
      ownSurface,
      parent,
    ]);
    // Pi reuses the blocks of a streaming answer that did not change; the rows it kept point into this list. Native
    // image rows cannot be kept that way: their markers belong to one frame.
    // For another width it draws them all anew.
    if (current && component.blocks && this.#rendered.get(component)?.width === width) {
      if (current.formulas.size || current.copyRoles.length > MAX_COPY_ROLES) component.blocks = undefined;
      else {
        created.copyRoles = current.copyRoles;
        created.room = current.room;
      }
    }
    this.#frames.set(component, created);
    return created;
  }

  #renderFrame(component: NativeMarkdown, frame: Frame, width: number, ownSurface: Surface): readonly string[] {
    const native = this.#nativeRender(component, width);
    const last = this.#rendered.get(component);
    if (last && last.native === native && last.frame === frame) return last.rows;
    const shared = this.#sharedRows(last, frame, native, width);
    const tail = shared ? native.slice(shared) : native;
    const drawn = frame.formulas.size
      ? tail.flatMap((line) => this.#formulas.formulaRows(component, frame, line, width))
      : tail;
    const wrapped = !frame.formulas.size && !component.defaultTextStyle?.bgColor && width - component.paddingX * 2 >= 2;
    const checked = clampRows(this.#tui, drawn, width, wrapped, component.paddingX);
    const painted = paintRows(this.#tui, checked, width, component.defaultTextStyle?.bgColor, ownSurface);
    const from = { roles: frame.copyRoles, source: component.text };
    const rows = this.#copyRoles.clean(painted.map(unfolded), from, last?.rows, shared);
    // Pin only the active stream's latest blocks. A superseded stream may never receive its final render.
    if (frame.context?.isStreaming) {
      this.#stream = {
        owner: this.#repaints.track(component),
        blocks: component.blocks instanceof WeakRef ? component.blocks.deref() : undefined,
        lexed: component.lexedBlocks instanceof WeakRef ? component.lexedBlocks.deref() : undefined,
      };
    } else this.#endStream(component);
    this.#rendered.set(component, { frame, native, cached: component.cachedLines, width, rows });
    return rows;
  }

  #sharedRows(last: RenderedRows | undefined, frame: Frame, native: readonly string[], width: number): number {
    if (
      !last ||
      last.width !== width ||
      last.frame.generation !== frame.generation ||
      last.frame.surfaceKey !== frame.surfaceKey ||
      last.frame.copyRoles !== frame.copyRoles ||
      frame.formulas.size ||
      last.frame.formulas.size
    )
      return 0;
    const limit = Math.min(native.length, last.native.length);
    let shared = 0;
    while (shared < limit && native[shared] === last.native[shared]) shared++;
    return shared;
  }

  #recover(component: NativeMarkdown, width: number, ownSurface: Surface): readonly string[] {
    this.#native.invalidate.call(component);
    this.#frames.delete(component);
    this.#rendered.delete(component);
    if (!this.#warned) {
      this.#warned = true;
      this.#options.warn();
    }
    this.#bypass++;
    try {
      return paintRows(
        this.#tui,
        clampRows(this.#tui, this.#native.render.call(component, width), width),
        width,
        component.defaultTextStyle?.bgColor,
        ownSurface,
      );
    } finally {
      this.#bypass--;
    }
  }

  #renderToken(component: NativeMarkdown, token: Token, width: number, next?: string, style?: unknown): string[] {
    const frame = this.#frames.get(component);
    if (!this.#options.enabled() || !frame) return this.#native.renderToken.call(component, token, width, next, style);
    const topLevel = frame.depth++ === 0;
    if (topLevel) numberEquations(component, frame, token);
    const previousInlineWidth = frame.inlineWidth;
    frame.inlineWidth = width;
    try {
      return this.#blocks.render({ component, frame, token, width, next, style, topLevel });
    } finally {
      frame.depth--;
      frame.inlineWidth = previousInlineWidth;
    }
  }
}

export function installAdapter(tui: Tui, version: string, options: AdapterOptions): MarkdownAdapter {
  checkMarkdown(tui, version);
  return new MarkdownAdapter(tui, options);
}
