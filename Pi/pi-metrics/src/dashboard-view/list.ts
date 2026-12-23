import type { Frame } from "./contract.ts";
import { type Items, Line, type Row, type Selection } from "./rows.ts";
import { type Group, Groups, INDENT } from "./sheet.ts";

interface List<T> {
  /** Its title and the names of its columns. */
  readonly head: string;
  readonly items: Items<T>;
  readonly selection: Selection;
  /** The rows it keeps, whatever stands below. */
  readonly minimum: number;
  readonly empty: string;
  render(item: T): string;
  click(index: number, item: T): void;
}

/** The least room in which something below a list is of use. */
const MIN_BELOW = 3;

/** The figures of a tab, a list to choose from, and groups below it as far as they fit whole. */
export function page<T>({ p, cols, bodyRows }: Frame, top: readonly Row[], list: List<T>, below: readonly Group[]) {
  const { head, items, selection, minimum } = list;
  const room = bodyRows - top.length - 1;
  const spare = room - Math.min(minimum, Math.max(1, items.length)) - 1;
  const foot = spare >= MIN_BELOW ? new Groups(1).draw(below, cols, spare, p) : [];
  const rows = Math.max(1, room - (foot.length ? foot.length + 1 : 0));
  const entries = items.length
    ? selection.draw(
        p,
        items,
        rows,
        (item) => list.render(item),
        (index, item) => list.click(index, item),
      )
    : [new Line().add(" ".repeat(INDENT) + p.muted(list.empty))];
  return [...top, head, ...entries, ...(foot.length ? ["", ...foot] : [])];
}
