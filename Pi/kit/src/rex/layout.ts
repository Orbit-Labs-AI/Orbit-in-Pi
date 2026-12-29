import { isRecord } from "../json.ts";

export type PaneRole = "viewer" | "task";
type Direction = "horizontal" | "vertical";

interface Split {
  split_id: string;
  direction: Direction;
  /** The share of `before`. */
  ratio: number;
  before: LayoutNode;
  after: LayoutNode;
}

interface LayoutNode {
  block_id?: string;
  split?: Split;
}

export interface SessionView {
  windows: { layers: { layout?: LayoutNode | null }[]; focused_block_id?: string; zoomed_block_id?: string }[];
}

/** A pane beside Pi: on which side, and its share of the space of both, from 0 to 1. */
export interface Beside {
  readonly side: "right" | "left" | "below" | "above";
  readonly share: number;
}

export interface Placement {
  /** The block or split whose space is divided. */
  anchor: string;
  direction: Direction;
  side: "before" | "after";
  /** The share of the part that comes first. */
  ratio: number;
}

export interface Resize {
  before_block_id: string;
  after_block_id: string;
  direction: Direction;
  ratio: number;
}

export interface PaneSize {
  columns?: number;
  rows?: number;
}

/** The part of a layout that holds the strip's panes and nothing else, and the direction they stack in. */
interface Strip {
  node: LayoutNode;
  direction: Direction;
}

const SIDE_BY_SIDE_COLUMNS = 120;
const RATIO_TOLERANCE = 0.01;

function leaves(node: LayoutNode | null | undefined): string[] {
  if (!node) return [];
  if (node.split) return [...leaves(node.split.before), ...leaves(node.split.after)];
  return node.block_id ? [node.block_id] : [];
}

const layoutsOf = (view: SessionView): LayoutNode[] =>
  view.windows.flatMap(({ layers }) => layers.flatMap(({ layout }) => layout ?? []));

function validLayout(node: unknown): boolean {
  if (!isRecord(node)) return false;
  const { split } = node;
  if (!split) return typeof node.block_id === "string" && node.block_id.startsWith("block:");
  return (
    isRecord(split) &&
    typeof split.split_id === "string" &&
    (split.direction === "horizontal" || split.direction === "vertical") &&
    typeof split.ratio === "number" &&
    Number.isFinite(split.ratio) &&
    validLayout(split.before) &&
    validLayout(split.after)
  );
}

export function isSessionView(value: unknown): value is SessionView {
  return (
    isRecord(value) &&
    Array.isArray(value.windows) &&
    value.windows.every(
      (window: unknown) =>
        isRecord(window) &&
        Array.isArray(window.layers) &&
        window.layers.every(
          (layer: unknown) => isRecord(layer) && (layer.layout === null || validLayout(layer.layout)),
        ),
    )
  );
}

export function presentBlocks(view: SessionView): Set<string> {
  return new Set(layoutsOf(view).flatMap(leaves));
}

function layoutHolding(view: SessionView, block: string): LayoutNode | undefined {
  return layoutsOf(view).find((layout) => leaves(layout).includes(block));
}

/** The user may have moved some of the panes to another tab. */
export function panesBeside(view: SessionView, block: string, panes: readonly string[]): string[] {
  const near = new Set(leaves(layoutHolding(view, block)));
  return panes.filter((pane) => near.has(pane));
}

function splitsOf(node: LayoutNode, direction: Direction): Split[] {
  const { split } = node;
  if (!split) return [];
  const own = split.direction === direction ? [split] : [];
  return [...own, ...splitsOf(split.before, direction), ...splitsOf(split.after, direction)];
}

function sideHolding({ split }: LayoutNode, blocks: readonly string[]): LayoutNode | undefined {
  return (
    split &&
    [split.before, split.after].find((side) => {
      const inside = new Set(leaves(side));
      return blocks.every((block) => inside.has(block));
    })
  );
}

/** A single pane stacks across the split that holds it: one on Pi's right takes the next below it, one below Pi the next on its right. */
function findStrip(view: SessionView, panes: readonly string[]): Strip | undefined {
  const root = panes.length ? layoutHolding(view, panes.at(-1) ?? "") : undefined;
  if (!root) return undefined;
  const inLayer = new Set(leaves(root));
  const ours = panes.filter((pane) => inLayer.has(pane));
  let node = root;
  let parent: LayoutNode | undefined;
  for (let side = sideHolding(node, ours); side; side = sideHolding(node, ours)) {
    parent = node;
    node = side;
  }
  if (!leaves(node).every((block) => ours.includes(block))) return undefined;
  const across: Direction = parent?.split?.direction === "vertical" ? "horizontal" : "vertical";
  return { node, direction: node.split?.direction ?? across };
}

/** How a pane stands beside Pi; undefined where it shares its place with others or stands beside something else. */
export function sideOf(view: SessionView, pane: string, pi: string): Beside | undefined {
  let node = layoutHolding(view, pane);
  while (node?.split) {
    const { before, after, direction, ratio }: Split = node.split;
    const first = before.block_id === pane;
    if (first || after.block_id === pane) {
      if (!leaves(first ? after : before).includes(pi)) return undefined;
      const [start, end] = direction === "horizontal" ? (["left", "right"] as const) : (["above", "below"] as const);
      return first ? { side: start, share: ratio } : { side: end, share: 1 - ratio };
    }
    node = leaves(before).includes(pane) ? before : after;
  }
  return undefined;
}

export function isWide({ columns = 0, rows = 0 }: PaneSize): boolean {
  return columns >= Math.max(SIDE_BY_SIDE_COLUMNS, 2 * rows);
}

/** A page above or below a task gets two rows to the task's one. Panes side by side still get equal columns. */
function weights(strip: Strip, roles: ReadonlyMap<string, PaneRole>, joining?: PaneRole) {
  const stacked = strip.direction === "vertical";
  const withTask = joining === "task" || leaves(strip.node).some((id) => roles.get(id) === "task");
  const weight = (role?: PaneRole) => (stacked && withTask && role === "viewer" ? 2 : 1);
  const sum = (ids: string[]) => ids.reduce((n, id) => n + weight(roles.get(id)), 0);
  return { sum, extra: weight(joining) };
}

/** Where a pane joins the open ones; undefined when none is open. */
export function besidePanes(
  view: SessionView,
  panes: readonly string[],
  roles: ReadonlyMap<string, PaneRole>,
  joining?: PaneRole,
): Placement | undefined {
  const newest = panes.at(-1);
  if (!newest) return undefined;
  const strip = findStrip(view, panes);
  if (!strip) return { anchor: newest, direction: "vertical", side: "after", ratio: 0.5 };
  const { sum, extra } = weights(strip, roles, joining);
  const size = sum(leaves(strip.node));
  const anchor = strip.node.split?.split_id ?? newest;
  return { anchor, direction: strip.direction, side: "after", ratio: size / (size + extra) };
}

export function balance(view: SessionView, panes: readonly string[], roles: ReadonlyMap<string, PaneRole>): Resize[] {
  const strip = findStrip(view, panes);
  if (!strip) return [];
  const { sum } = weights(strip, roles);
  return splitsOf(strip.node, strip.direction).flatMap((split) => {
    const before = leaves(split.before);
    const after = leaves(split.after);
    const size = sum(before);
    const ratio = size / (size + sum(after));
    const [last, first] = [before.at(-1), after.at(0)];
    if (!last || !first || Math.abs(split.ratio - ratio) < RATIO_TOLERANCE) return [];
    return [{ before_block_id: last, after_block_id: first, direction: split.direction, ratio }];
  });
}

/** The resize of the split that divides two panes, which other panes may share, so that the first one's side gets `share`. */
export function resizeBetween(view: SessionView, first: string, second: string, share: number): Resize | undefined {
  let node = layoutHolding(view, first);
  while (node?.split) {
    const { before, after, direction }: Split = node.split;
    const [inBefore, inAfter] = [leaves(before), leaves(after)];
    if ([first, second].every((block) => inBefore.includes(block))) node = before;
    else if ([first, second].every((block) => inAfter.includes(block))) node = after;
    else {
      const [last, next] = [inBefore.at(-1), inAfter.at(0)];
      const known = [...inBefore, ...inAfter].includes(second) && first !== second;
      if (!last || !next || !known) return undefined;
      return {
        before_block_id: last,
        after_block_id: next,
        direction,
        ratio: inBefore.includes(first) ? share : 1 - share,
      };
    }
  }
  return undefined;
}
