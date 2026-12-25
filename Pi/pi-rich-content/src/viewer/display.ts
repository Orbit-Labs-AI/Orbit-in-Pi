import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import type { ArtifactReport } from "../artifacts/report.ts";
import type { PassagePlace } from "../browser/page-replies.ts";
import type { Surface } from "../host/surface.ts";
import type { WaitingQuote } from "../replies/quote.ts";
import type { MediaItem, PageItem } from "./media.ts";

export const MIN_CHAT_COLUMNS = 56;
export const MIN_PANEL_COLUMNS = 40;

interface ViewSettings {
  "keys.viewer": string;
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

/** Only Pi supplies an overlay. In a separate pane the terminal owns keyboard focus, and says who has it. */
export type ViewHost = Host &
  (
    | { readonly pane?: never; readonly ctx: ViewContext & { readonly ui: Pick<ExtensionUIContext, "custom"> } }
    | {
        readonly pane: { focusChat(): void; readonly focused: boolean; readonly canHide: boolean };
        readonly ctx: ViewContext;
      }
  );

interface Host {
  readonly surface: Pick<Surface, "screen" | "showImages" | "placeholders" | "showsPages" | "fullscreen" | "protocol">;
  readonly settings: { get<K extends keyof ViewSettings>(key: K): ViewSettings[K] };
  copy(text: string): Promise<void>;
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
  /** Puts the viewer away or brings it back as it was. With `keyboard` it gets the keyboard too, if it had it then. */
  setVisible(shown: boolean, keyboard: boolean): void | Promise<void>;
  /** What is on it. One that is put away stays away. */
  show(view: View, focus: boolean): void | Promise<void>;
  warm(generated: boolean): void | Promise<void>;
  cancelWarm?(): void;
  settingsChanged?(): void;
  present(view: View<PageItem>, picture: boolean): Promise<ArtifactReport>;
  notice(text: string): void;
  /** Colors these passages of pages, now and in pages that open later. */
  mark(quotes: readonly WaitingQuote[]): void;
  /** Gives the keyboard back to a chat on the same screen. */
  leave?(): void;
  reconcile(): void;
  dispose(reload?: boolean, waiting?: PageItem): Promise<void>;
}
