import * as tui from "@earendil-works/pi-tui";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { hasMethods } from "../host/compatibility.ts";
import type { Surface } from "../host/surface.ts";

/** Private members of Pi's fullscreen TUI, checked before they are used. */
interface FullscreenTui extends TUI {
  layoutRoot?: Component;
  setLayoutRoot(component: Component | undefined): void;
}
interface Compositor {
  compositeOverlays?(lines: string[], width: number, height: number): string[];
}
/** What a stack or a scroll view says about its layout, through the symbol Pi's layout reads. */
interface LayoutNode {
  entries?: readonly { component: Component }[];
  component?: Component;
  state?: { scrollTop: number; viewportHeight: number; getContentWidth(width: number): number };
}

const OWNER = Symbol.for("orbit.pi-rich-content.dock");
const LAYOUT_NODE = "@earendil-works/pi-tui/layout-node";
const MAX_PICTURE_ROWS = 200;
const PICTURE = "\x1b_G";

export interface Dock {
  readonly mounted: boolean;
  remove(): void;
}

/** Pi normalizes stack children on insertion. Set the basis before it measures either child, including on a resize. */
class Beside extends tui.HStack {
  constructor(root: Component, panel: Component, columns: (width: number) => number) {
    super([
      { component: root, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: panel, grow: 0, shrink: 0 },
    ]);
    const entry = this.entries[1]!;
    entry.visible = ({ width }) => (entry.basis = columns(width)) > 0;
  }
}

export function dockBeside(surface: Surface, panel: Component, columns: (width: number) => number): Dock | undefined {
  const screen = surface.screen;
  const host = screen as FullscreenTui;
  const root = screen && tui.isViewportTUI(screen) ? host.layoutRoot : undefined;
  if (!root || !screen || !hasMethods(tui, ["HStack"])) return undefined;
  const width = (total: number) => (surface.docked = columns(total));
  const stack = new Beside(root, panel, width);
  const undo = completePictureRows(() =>
    host.layoutRoot === stack && surface.docked ? { root, panel, width: surface.docked } : undefined,
  );
  width(screen.terminal.columns);
  host.setLayoutRoot(stack);
  return {
    get mounted() {
      return host.layoutRoot === stack;
    },
    remove() {
      undo();
      surface.docked = 0;
      if (host.layoutRoot === stack) host.setLayoutRoot(root);
    },
  };
}

/**
 * Two things Pi's layout leaves out when the chat is narrower than the screen: a row on which a chat picture starts
 * passes through whole, without the panel's part, and a picture that is scrolled half out of view is not drawn at all.
 */
function completePictureRows(
  beside: () => { root: Component; panel: Component; width: number } | undefined,
): () => void {
  // SAFETY: compositeOverlays is a protected method of the TUI base class; it is checked before it is shadowed here.
  const prototype = tui.TuiAltScreen?.prototype as unknown as (Compositor & { [OWNER]?: boolean }) | undefined;
  const original = prototype?.compositeOverlays;
  if (!prototype || prototype[OWNER] || typeof original !== "function" || Object.hasOwn(prototype, "compositeOverlays"))
    return () => {};
  function compositeOverlays(this: unknown, lines: string[], width: number, height: number): string[] {
    const docked = beside(),
      chat = width - (docked?.width ?? 0);
    // A window that just became narrower than the panel shows one frame before the viewer follows.
    if (!docked || chat < 1) return (original as NonNullable<typeof original>).call(this, lines, width, height);
    let rows: readonly string[] | undefined;
    // The panel's part is written after the picture's command, which leaves the cursor where it was.
    const complete = (line: string, index: number): string => {
      rows ??= docked.panel.render(docked.width);
      return `${line}\x1b[${chat + 1}G${rows[index] ?? ""}`;
    };
    const cut = lines[0]?.includes(PICTURE) ? undefined : cutPicture(docked.root, chat);
    const whole = lines.map((line, index) => {
      if (index === 0 && cut) return complete(cut, 0);
      const at = line.indexOf(PICTURE);
      return at < 0 || tui.visibleWidth(line.slice(0, at)) >= chat ? line : complete(line, index);
    });
    return (original as NonNullable<typeof original>).call(this, whole, width, height);
  }
  prototype.compositeOverlays = compositeOverlays;
  prototype[OWNER] = true;
  return () => {
    if (prototype.compositeOverlays === compositeOverlays) delete prototype.compositeOverlays;
    delete prototype[OWNER];
  };
}

function layoutNode(component: Component | undefined): LayoutNode | undefined {
  const describe = (component as unknown as Record<symbol, unknown> | undefined)?.[Symbol.for(LAYOUT_NODE)];
  return typeof describe === "function" ? (describe.call(component) as LayoutNode) : undefined;
}

/** The command that draws the visible rest of a picture whose top is scrolled out of the chat. */
function cutPicture(root: Component, width: number): string | undefined {
  const { component, state } = layoutNode(layoutNode(root)?.entries?.[0]?.component) ?? {};
  if (!component || !state?.scrollTop) return undefined;
  const lines = component.render(state.getContentWidth(width)),
    top = state.scrollTop;
  for (let row = top - 1; row >= Math.max(0, top - MAX_PICTURE_ROWS); row--) {
    const line = lines[row];
    if (line?.includes(PICTURE)) return withoutTop(line, top - row, state.viewportHeight);
  }
  return undefined;
}

/** A picture's command that leaves out its first `hidden` rows; undefined when nothing of it is left. */
function withoutTop(line: string, hidden: number, visible: number): string | undefined {
  const match = /\x1b_G([^;]*);([A-Za-z0-9+/]{32})/.exec(line);
  const [, given = "", head = ""] = match ?? [];
  const rows = Number(/(?:^|,)r=(\d+)/.exec(given)?.[1] ?? 0);
  if (!match || hidden >= rows) return undefined;
  const heightPx = Buffer.from(head, "base64").readUInt32BE(20);
  const shown = Math.min(visible, rows - hidden),
    from = Math.floor((heightPx * hidden) / rows);
  const controls = [
    ...given.split(",").filter((control) => !/^[yhr]=/.test(control)),
    `y=${from}`,
    `h=${Math.max(1, Math.min(heightPx, Math.ceil((heightPx * (hidden + shown)) / rows)) - from)}`,
    `r=${shown}`,
  ].join(",");
  return `${line.slice(0, match.index)}\x1b_G${controls};${line.slice(match.index + given.length + 4)}`;
}
