export type Way = "up" | "down" | "left" | "right";

/** What a view says of its blocks. One is whatever the view makes of it: a set only compares their keys. */
export interface BlockView<Block, Point> {
  /** What a click there is about, or nothing. A heading may stand for its section, and the first line of a function for all of it. */
  at(point: Point): Block | undefined;
  /**
   * The smallest block that lies there. A drag goes from one of these to another: with `from`, where it began, the answer
   * is never a block around that, and it may be the nearest one in reach.
   */
  spot(point: Point, from?: Block): Block | undefined;
  /** Where an arrow key leads: left out of a block and right into it, up and down to its neighbors; in a grid to a cell. */
  step(block: Block, way: Way): Block | undefined;
  /** What a drag between two blocks takes, in the order one reads it. Neither of them holds the other. */
  span(from: Block, to: Block): readonly Block[];
  /** The same for the same block, whichever way one came to it. */
  key(block: Block): string;
  /** Whether a block is a part of another one, and not that one itself. */
  holds(outer: Block, inner: Block): boolean;
  /** Whether a block that was chosen in another view of the same document is one here as well. */
  knows?(block: Block): boolean;
  /** Which part of a chosen block goes alone when one clicks on a spot in it. Without this it goes as a whole. */
  part?(whole: Block, spot: Block): Block;
  /** What is left of a block without another one, which it need not touch. Needed where a drag gives one long block. */
  without?(whole: Block, other: Block): readonly Block[];
}

export interface ChosenBlock<Block, Point> {
  readonly block: Block;
  /** The view it was chosen in; it means nothing to another one. */
  readonly view: BlockView<Block, Point>;
}

/** Each step says whether it changed anything that is drawn. */
export declare class BlockSet<Block, Point> {
  constructor(view: BlockView<Block, Point>);
  get view(): BlockView<Block, Point>;
  get cursor(): Block | undefined;
  get chosen(): readonly ChosenBlock<Block, Point>[];
  get dragging(): boolean;
  look(view: BlockView<Block, Point>): void;
  has(block: Block): boolean;
  hover(point: Point): boolean;
  goTo(block: Block | undefined): void;
  press(point: Point): boolean;
  drag(point: Point): boolean;
  release(point?: Point): boolean;
  cancel(): boolean;
  move(way: Way, extend?: boolean): boolean;
  toggle(): boolean;
  add(block: Block): void;
  replace(entry: ChosenBlock<Block, Point>, block: Block): ChosenBlock<Block, Point>;
  clear(): void;
}
