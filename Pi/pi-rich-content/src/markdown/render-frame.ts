import type { MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import type { DefaultTextStyle, Image, MarkdownOptions, MarkdownTheme } from "@earendil-works/pi-tui";
import type { MathImage, MathLookup, MathRequest } from "../pictures/math-cache.ts";
import type { Thumbnail } from "../pictures/thumbnails.ts";
import type { VisualSource } from "../pictures/visual-types.ts";
import type { ImageScope } from "../terminal/image-layers.ts";
import type { SequenceSink } from "../terminal/kitty.ts";
import type { sampleBackground } from "./background.ts";
import type { Paint, Token } from "./layout.ts";
import type { RowRole } from "./selection.ts";
import type { Converted } from "./written-code.ts";

export type Tui = typeof import("@earendil-works/pi-tui");
export interface NativeMarkdown {
  text: string;
  paddingX: number;
  paddingY: number;
  theme: MarkdownTheme;
  defaultTextStyle?: DefaultTextStyle;
  options: MarkdownOptions;
  cachedLines?: readonly string[];
  cachedText?: string;
  cachedWidth?: number;
  cachedTokens?: WeakRef<{ source: string; tokens: Token[] }>;
  /** Pi's rendered blocks by source: while an answer streams, only blocks that changed go through renderToken again. */
  blocks?: WeakRef<object>;
  /** The colored code of the block that is being drawn, by language and text. Pi keeps it for every width. */
  blockHighlightedCode?: unknown;
  lexedBlocks?: WeakRef<object>;
  render(width: number): readonly string[];
  invalidate(): void;
  applyDefaultStyle(text: string): string;
  renderToken(token: Token, width: number, next?: string, style?: unknown): string[];
  renderInlineTokens(tokens: Token[], style?: unknown): string;
}
export interface Formula {
  marker: string;
  source: string;
  raw: string;
  /** The number its first line gets, if its lines are numbered. */
  number?: number;
  image?: Image;
  imageData?: MathImage;
}
export interface Frame {
  readonly component: NativeMarkdown;
  draft: boolean;
  input: boolean;
  generation: number;
  depth: number;
  context?: MarkdownTransformContext;
  formulas: Map<string, Formula>;
  mathColor?: string;
  images: number;
  visuals: number;
  /** The numbers given to equations so far, and the first one of each formula in the current block. */
  equations: number;
  numbers: WeakMap<Token, number>;
  /**
   * The room for a line of text here, whether what stands on its own there keeps to the left, and whether something
   * stands before the text in its first line.
   */
  inlineWidth: number;
  inlineFlush: boolean;
  inlineLed: boolean;
  /** The HTML block that is being drawn. */
  html?: Converted;
  parent: Surface;
  surfaceKey: string;
  colored: boolean;
  inBox: boolean;
  canvas?: [number, number, number];
  /** What rows stand for when a fullscreen selection copies them. Shared with the next frame while Pi reuses blocks. */
  copyRoles: RowRole[];
  /** Set where a diagram or picture was asked for: the rows it could take. Only these follow the height of the screen. */
  room?: { readonly scope: ImageScope; readonly rows: number | undefined };
}
export interface AdapterOptions {
  enabled(): boolean;
  printingTranscript?(): boolean;
  images(): boolean;
  foreground(context: MarkdownTransformContext): string;
  visible?(component: object): boolean;
  /** With `look` the answer is only whether it has come: it does not count as delivered. */
  math(request: MathRequest, visible: () => boolean, look?: boolean): MathLookup;
  /** Starts the worker while a formula is still being written. */
  warmMath?(): void;
  draftMath?(request: MathRequest): MathLookup;
  placeholders?(): boolean;
  sequence?: SequenceSink;
  /** The rows on screen in fullscreen mode, where the user sees no others; undefined elsewhere. */
  screen?(): readonly string[] | undefined;
  /** The oldest formula images went for newer ones: draw everything again. */
  gaveUp?(): void;
  surface?(): string;
  /** The columns the chat has. With others every answer is laid out again. */
  columns?(): number;
  drawing?(active: boolean): void;
  environmentChanged?(): void;
  /** A drawing begins in which every answer asks for its pictures again: those nobody asks for can go behind it. */
  renewed?(): void;
  hint?(): void;
  background?(text: string): string;
  /** The address of a link in a component whose theme resolves none (cards, the input field). */
  resolveLink?(href: string): string | undefined;
  fileLinks?(): boolean;
  diagrams?(streaming?: boolean): boolean;
  /** Rows for a diagram or image; `pending` is called while the visual is still being produced. */
  visual?(
    source: VisualSource,
    width: number,
    scope: ImageScope,
    pending: () => void,
    visible: () => boolean,
  ): string[];
  /** The rows a diagram or image can take there, which follow the height of the screen. */
  visualRows?(scope: ImageScope): number;
  openVisual?(color: number): boolean;
  clearVisual?(scope: "draft" | "input"): void;
  thumbnail?(href: string, columns: number, cellAspect: number, visible: () => boolean): Thumbnail | undefined;
  layout?(): boolean;
  cjkBold?(): boolean;
  html?(): boolean;
  frames?(): "open" | "boxed";
  answerImages?(): boolean;
  warn(): void;
}
export type Surface = ReturnType<typeof sampleBackground>;
export type CellSize = ReturnType<Tui["getCellDimensions"]>;

export interface NativeMethods {
  render: NativeMarkdown["render"];
  renderToken: NativeMarkdown["renderToken"];
  renderInline: NativeMarkdown["renderInlineTokens"];
  invalidate: NativeMarkdown["invalidate"];
}

export interface BlockRender {
  component: NativeMarkdown;
  frame: Frame;
  token: Token;
  width: number;
  next?: string;
  style?: unknown;
  topLevel: boolean;
}

export interface RenderHost {
  readonly tui: Tui;
  readonly options: AdapterOptions;
  readonly native: NativeMethods;
  frameOf(component: NativeMarkdown): Frame | undefined;
  /** Lay the component out again when this formula is there, or without one, when any picture is. */
  wait(component: NativeMarkdown, picture?: MathRequest): void;
  paint(component: NativeMarkdown): Paint;
}

export const spaceAfter = (lines: string[], next?: string): string[] =>
  next && next !== "space" ? [...lines, ""] : lines;

export function visualScope(frame: Frame): ImageScope {
  if (frame.input) return "input";
  if (frame.draft) return "draft";
  return "transcript";
}

export function freeMarker(source: string, formulas: ReadonlyMap<string, Formula>): string | undefined {
  for (let codepoint = 0xe000 + formulas.size; codepoint < 0xf800; codepoint++) {
    const marker = String.fromCharCode(codepoint);
    if (!source.includes(marker) && !formulas.has(marker)) return marker;
  }
  return undefined;
}

export function createFrame(
  component: NativeMarkdown,
  width: number,
  kind: Pick<Frame, "draft" | "input" | "generation" | "surfaceKey" | "inBox">,
  [own, parent]: [Surface, Surface],
): Frame {
  return {
    ...kind,
    component,
    depth: 0,
    formulas: new Map(),
    images: 0,
    visuals: 0,
    equations: 0,
    numbers: new WeakMap(),
    parent,
    inlineWidth: Math.max(1, width - component.paddingX * 2),
    inlineFlush: false,
    inlineLed: false,
    copyRoles: [],
    colored: Boolean(own?.code || parent?.code),
    canvas: own?.rgb ?? parent?.rgb,
    // Custom cards may never call a message transformer; render them as finished answers unless told otherwise.
    context: { messageType: "assistant", isStreaming: false, availableWidth: width },
  };
}
