import type { Construct } from "./inline.ts";
import type { Piece, Ruler } from "./pieces.ts";

/** Marks up to this width always show in full: rows break early enough to have room for them. Longer ones scroll. */
const ROOM = 8;
const CJK =
  /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;

/** An attachment or a long paste, which the cursor treats as one character. */
const LABEL = /^\[.+\]$/;

export interface RowStart {
  readonly from: number;
  /** A label across the break is still one step for Pi's cursor. */
  readonly label?: { from: number; to: number };
}

/** What stays on one row: a character with the marks at it, or something that is drawn as one. */
interface Cluster extends RowStart {
  readonly width: number;
  readonly space: boolean;
  readonly cjk: boolean;
  /** The columns that the marks at it take when they show. */
  readonly marks: [Construct, number][];
}

/** The columns a row keeps free for the marks of any one construct in it. */
class Room {
  readonly #marks = new Map<Construct, number>();

  get columns(): number {
    let most = 0;
    for (const width of this.#marks.values()) if (width <= ROOM) most = Math.max(most, width);
    return most;
  }

  static for(clusters: readonly Cluster[]): Room {
    return clusters.reduce((room, cluster) => room.add(cluster), new Room());
  }

  add({ marks }: Cluster): this {
    for (const [construct, width] of marks) this.#marks.set(construct, (this.#marks.get(construct) ?? 0) + width);
    return this;
  }
}

/** The columns that pieces keep free beside what they show. */
export function roomFor(ruler: Ruler, pieces: readonly Piece[]): number {
  const marks = pieces.flatMap((piece): [Construct, number][] => extra(ruler, piece));
  return new Room().add({ from: 0, width: 0, space: false, cjk: false, marks }).columns;
}

const extra = (ruler: Ruler, { mark, text }: Piece): [Construct, number][] =>
  mark ? [[mark.of, Math.max(0, mark.width - ruler.measure(text))]] : [];

function clustersOf(ruler: Ruler, pieces: readonly Piece[], width: number): Cluster[] {
  const clusters: Cluster[] = [];
  let before: { from: number; marks: [Construct, number][] } | undefined;
  const add = (
    from: number,
    text: string,
    marks: [Construct, number][] = [],
    plain = false,
    label?: RowStart["label"],
  ): void => {
    const space = plain && !text.trim();
    clusters.push({
      from: before?.from ?? from,
      label,
      width: ruler.measure(text),
      space,
      cjk: plain && !space && CJK.test(text),
      marks: [...(before?.marks ?? []), ...marks],
    });
    before = undefined;
  };
  for (const piece of pieces) {
    const { from, mark, text, whole } = piece;
    const last = clusters.at(-1);
    if (!whole) {
      for (const { index, segment } of ruler.segment(text)) {
        // A label wider than the field is cut like text; the cursor still steps over it at once.
        const parts = LABEL.test(segment) && ruler.measure(segment) > width ? [...segment] : [segment];
        let at = from + index;
        const label = parts.length > 1 ? { from: at, to: at + segment.length } : undefined;
        for (const character of parts) {
          add(at, character, [], true, label);
          at += character.length;
        }
      }
    } else if (text) add(from, text, extra(ruler, piece));
    else if (mark?.closes && last) last.marks.push(...extra(ruler, piece));
    else before = { from: before?.from ?? from, marks: [...(before?.marks ?? []), ...extra(ruler, piece)] };
  }
  return clusters;
}

const total = (clusters: readonly Cluster[]): number => clusters.reduce((sum, { width }) => sum + width, 0);

/** The columns where the rows of a line begin: where Pi's editor breaks plain text. Later rows are `hang` narrower. */
export function breaks(ruler: Ruler, pieces: readonly Piece[], width: number, hang: number): RowStart[] {
  const starts: RowStart[] = [{ from: 0 }];
  const used = pieces.reduce((sum, { text }) => sum + ruler.measure(text), 0);
  if (used + roomFor(ruler, pieces) <= width) return starts;
  const clusters = clustersOf(ruler, pieces, width - hang);
  const fits = (tail: readonly Cluster[]): boolean => total(tail) + Room.for(tail).columns <= width - hang;
  let [first, turn, columns] = [0, 0, 0];
  let room = new Room();
  clusters.forEach((cluster, index) => {
    room.add(cluster);
    if (columns + cluster.width + room.columns > width - (starts.length > 1 ? hang : 0) && index > first) {
      first = turn > first && fits(clusters.slice(turn, index + 1)) ? turn : index;
      starts.push(clusters[first]!);
      columns = total(clusters.slice(first, index));
      room = Room.for(clusters.slice(first, index + 1));
    }
    columns += cluster.width;
    const next = clusters[index + 1];
    if (next && !next.space && (cluster.space || cluster.cjk || next.cjk)) turn = index + 1;
  });
  return starts;
}
