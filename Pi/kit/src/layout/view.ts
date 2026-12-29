import type { Line } from "./line.ts";
import type { Look } from "./look.ts";

/** Something the user can do: by its key, by a click on it, or from the list behind "More". */
export interface Action {
  /** As Pi names keys: `r`, `enter`, `ctrl+r`. */
  readonly key: string;
  readonly label: string;
  /** Where there is no room it is found behind "More", the highest rank first. */
  readonly rank?: number;
  /** For an answer that needs to be thought about: only once the end of the text has been on the screen. */
  readonly afterReading?: boolean;
  run(): void;
}

/** What a panel shows between its title and its actions. */
export interface View {
  readonly title: string;
  /** Where in it the user is, such as `4/18` or `62%`. */
  readonly place: string;
  readonly actions: readonly Action[];
  /** What leaving is called here, such as `decline`. */
  readonly leave?: string | undefined;
  /** Letters go into a text now and call no actions. */
  readonly typing?: boolean;
  /** A part of the text has not been on the screen yet. */
  readonly unread?: boolean;
  /** Rows of its own in place of the title, such as tabs: `rows` at most, which is one on a low screen. */
  bar?(width: number, rows: number, look: Look): readonly Line[] | undefined;
  /** Its rows, as many as it needs and `rows` at most. */
  draw(width: number, rows: number, look: Look): readonly Line[];
  /** `text` is what the key types. Tells whether it was a key of this view. */
  press(key: string, text?: string): boolean;
  scroll(rows: number): void;
  dispose?(): void;
}

/** Keep paging one tap away before secondary actions such as search and refresh. */
export function paging(view: Pick<View, "press">): Action[] {
  return ["pageUp", "pageDown"].map((key) => ({ key, label: "", rank: 1, run: () => void view.press(key) }));
}

/** Where views open further ones. */
export interface Views {
  /** Shows a view until the user goes back; with `above`, in place of what that one has opened. */
  open(view: View, above?: View): void;
  back(): void;
  redraw(): void;
}

/** Cells of the title's row that are not for the title. */
export const TITLE_FRAME = 4;
