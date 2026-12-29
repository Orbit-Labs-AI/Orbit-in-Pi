import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { ArtifactReport } from "../artifacts/report.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import type { Surface } from "../host/surface.ts";
import type { WaitingReply } from "../replies/reply.ts";
import type { KittyFeedback } from "../terminal/kitty-file.ts";
import type { MediaItem, PageItem } from "./media.ts";
import type { Stand } from "./saved-view.ts";

export type Placement = "side" | "full";

export interface Frame extends Component {
  focused: boolean;
  readonly holdsEscape?: boolean;
  /** Whether what is typed goes into something, such as a field of a page, its search or a comment. */
  takesText?(): Promise<boolean>;
  close(dismissed?: boolean): void;
  reconcile(): void;
}

export interface Layout {
  readonly mounted: boolean;
  readonly placement: Placement;
  readonly dialogOpen: boolean;
  canDock(): boolean;
  width(columns: number): number;
  toggle?(): void;
  mount(frame: Frame, placement: Placement, focus: boolean): void;
  focus(): void;
  leave(): void;
  unmount(): void;
}

export const MIN_CHAT_COLUMNS = 56;
export const MIN_PANEL_COLUMNS = 40;
/** Whether a chat and a viewer have room side by side in so many columns. */
export const fitsBeside = (columns = 0): boolean => columns >= MIN_CHAT_COLUMNS + MIN_PANEL_COLUMNS;

interface ViewSettings {
  "keys.viewer": string;
  "keys.place": string;
  "keys.select": string;
  "keys.reply": string;
  "keys.aside": string;
  "replies.bar": boolean;
  "artifacts.open": "side" | "full" | "off";
  "artifacts.libraries": boolean;
}

export type ViewerTheme = Pick<Theme, "fg" | "bg" | "inverse" | "bold" | "appearance">;

interface ViewContext {
  readonly cwd: string;
  readonly ui: { readonly theme: ViewerTheme };
}

export interface DrawingScreen extends KittyFeedback {
  readonly terminal: {
    readonly columns: number;
    readonly rows: number;
    readonly kittyProtocolActive?: boolean;
    write(text: string): void;
  };
}

export interface ViewHost {
  readonly ctx: ViewContext;
  readonly pane?: { readonly focused: boolean } | undefined;
  readonly surface: Pick<Surface, "showImages" | "placeholders" | "showsPages" | "fullscreen" | "protocol"> & {
    readonly screen: DrawingScreen | undefined;
  };
  readonly settings: { get<K extends keyof ViewSettings>(key: K): ViewSettings[K] };
  readonly agentDir: string;
  readonly enabled: boolean;
  readonly browser: string | undefined;
  requestRender(): void;
  openOutside(path: string): Promise<boolean>;
  openAddress(address: string): Promise<boolean>;
}

/** Pi owns the list. A pane asks it only for the item being opened, never an entire transcript of picture bytes. */
export interface View<T extends MediaItem = MediaItem> {
  readonly start: T;
  /** What to go to in the page it starts with. */
  readonly passage?: PassagePlace | undefined;
  readonly spot?: unknown;
  count(): number;
  index(key: string): number;
  select(index: number, selected: (item: MediaItem) => void): void;
}

/** Whether two items show the same thing: their keys name places, and another picture can stand in the same one. */
export function showsSame(one: MediaItem, other: MediaItem): boolean {
  if (one.kind === "picture")
    return (
      other.kind === "picture" &&
      (one.data === undefined
        ? other.data === undefined && one.file === other.file && one.stamp === other.stamp
        : one.data === other.data)
    );
  if (one.kind === "diagram") return other.kind === "diagram" && one.source === other.source;
  if (one.kind === "link") return other.kind === "link" && one.href === other.href;
  if (one.kind === "page")
    return other.kind === "page" && one.path === other.path && !!one.generated === !!other.generated;
  return one.kind === other.kind && one.path === other.path;
}

export type DisplayState = "shown" | "away" | "closed";

export interface Display {
  readonly state: DisplayState;
  /** Only a display with a single current item has a key. */
  readonly key?: string | undefined;
  /** Puts the viewer away or brings it back as it was. With `keyboard` it gets the keyboard too, if it had it then. */
  setVisible(shown: boolean, keyboard: boolean, temporary?: boolean): void | Promise<void>;
  /** What is on it. One that is put away stays away. */
  show(view: View, focus: boolean, stand?: Stand): void | Promise<void>;
  move?(): Promise<void>;
  /** A hidden viewer comes back in the place that suits the window by now. */
  reseat?(): void;
  warm(generated: boolean): void | Promise<void>;
  cancelWarm?(): void;
  settingsChanged?(): void;
  present(view: View<PageItem>, picture: boolean): Promise<ArtifactReport>;
  notice(text: string): void;
  /** Colors these passages of pages, now and in pages that open later. */
  mark(quotes: readonly WaitingReply[]): void;
  /** Gives the keyboard back to a chat on the same screen. */
  leave?(): void;
  reconcile(): void;
  dispose(reload?: boolean, waiting?: PageItem): Promise<void>;
}
