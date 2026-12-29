type Lines = readonly string[];
interface Children {
  readonly width: number;
  readonly height: number;
  readonly children: readonly Drawn[];
  readonly entries: readonly ({ kind: "lines"; lines: Lines } | { kind: "nested"; childLines: Children })[];
}
interface Drawn {
  readonly childLines?: Children;
  readonly paddingY?: number;
  readonly paddingX?: number;
}
interface Box {
  readonly component: Drawn;
  readonly children: readonly Box[];
  readonly scrollView?: object;
  readonly lines?: Lines;
  readonly rect: { x: number; y: number; width: number; height: number };
  readonly lineOffset?: number;
}
export interface Selection {
  readonly start: { row: number; scrollView?: object };
  readonly end: { row: number };
}
/** A place in the rows of a component: in front of the cell in this column. */
export interface CellPlace {
  readonly row: number;
  readonly column: number;
}
/** A component as it stands in the rows of a screen. */
export interface ShownComponent {
  readonly component: object;
  readonly rows: Lines;
  readonly width: number;
  readonly top: number;
  readonly left: number;
}

// Pi keeps the exact child outputs behind padded and zoned rows.
function visitRows(
  root: Box | undefined,
  selection: Selection,
  inspect: (component: Drawn, lines: Lines, top: number, left: number, width: number) => void,
) {
  const { start, end } = selection;
  function visit(component: Drawn, lines: Lines, top: number, left: number, width: number) {
    if (top > end.row || top + lines.length <= start.row) return;
    inspect(component, lines, top, left, width);
    if (component.childLines) {
      descend(component.childLines, top + (component.paddingY ?? 0), left + (component.paddingX ?? 0));
    }
  }
  function descend(children: Children, top: number, left: number) {
    if (!Array.isArray(children.entries) || !Array.isArray(children.children)) return;
    for (const [i, entry] of children.entries.entries()) {
      if (top > end.row) break;
      const height = entry.kind === "lines" ? entry.lines.length : entry.childLines.height;
      if (top + height > start.row) {
        if (entry.kind === "lines") visit(children.children[i], entry.lines, top, left, children.width);
        else descend(entry.childLines, top, left);
      }
      top += height;
    }
  }
  function walk(box: Box) {
    if (start.scrollView && box.scrollView === start.scrollView) {
      const child = box.children[0];
      if (child?.lines) visit(child.component, child.lines, 0, 0, child.rect.width);
      return;
    }
    if (!start.scrollView && box.lines)
      visit(box.component, box.lines, box.rect.y - (box.lineOffset ?? 0), box.rect.x, box.rect.width);
    if (Array.isArray(box.children)) for (const child of box.children) walk(child);
  }
  if (root) walk(root);
}
interface ScrollView {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  scrollTo(row: number): void;
}
export interface Layout {
  root?: Box;
  primaryScrollView?: ScrollView;
}
export interface DrawnScreen {
  readonly currentLayout?: Layout;
}

export function selectedRows<T>(root: Box | undefined, selection: Selection, metadata: WeakMap<Lines, readonly T[]>) {
  const result = new Map<number, { value: T; left: number; values: readonly T[]; index: number }>();
  visitRows(root, selection, (_, lines, top, left) => {
    const values = metadata.get(lines);
    if (!values) return;
    for (
      let row = Math.max(selection.start.row, top);
      row <= Math.min(selection.end.row, top + values.length - 1);
      row++
    ) {
      const value = values[row - top];
      if (value !== undefined) result.set(row, { value, left, values, index: row - top });
    }
  });
  return result;
}

/** The chat, and where on the screen it is drawn. */
export function chatArea({
  currentLayout,
}: DrawnScreen): { view: ScrollView; rect: Box["rect"]; content?: Lines } | undefined {
  const view = currentLayout?.primaryScrollView;
  const find = (box: Box): Box | undefined =>
    box.scrollView === view ? box : box.children.map(find).find((child) => child !== undefined);
  const box = view && currentLayout?.root && find(currentLayout.root);
  return box && { view, rect: box.rect, content: box.children[0]?.lines };
}

/** What is drawn in the selected rows, the outer components before those inside them. */
export function selectedComponents(root: Box | undefined, selection: Selection): ShownComponent[] {
  const found: ShownComponent[] = [];
  visitRows(root, selection, (component, rows, top, left, width) => found.push({ component, rows, top, left, width }));
  return found;
}

const visible = new WeakMap<Layout, WeakSet<object>>();
export function onScreen(screen: DrawnScreen, component: object): boolean {
  const frame = screen.currentLayout,
    scroll = frame?.primaryScrollView;
  if (!frame || !scroll) return false;
  let known = visible.get(frame);
  if (!known) {
    const set = new WeakSet<object>();
    const start = { row: scroll.scrollTop, scrollView: scroll };
    visitRows(frame.root, { start, end: { row: start.row + scroll.viewportHeight - 1 } }, (item) => set.add(item));
    visible.set(frame, set);
    known = set;
  }
  return known.has(component);
}
