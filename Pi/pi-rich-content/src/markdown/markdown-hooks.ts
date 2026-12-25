import type { MarkdownTheme, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { hasMethods, hasWritableMethods } from "../host/compatibility.ts";
import { patchMethods } from "../host/patch.ts";
import { installSurfaces } from "./background.ts";
import type { Token } from "./layout.ts";
import type { AdapterOptions, NativeMarkdown, NativeMethods, Tui } from "./render-frame.ts";
import { installSelectionCopy, type CopyRoles } from "./selection.ts";

type MouseHandler = (this: NativeMarkdown, event: TuiMouseEvent) => TuiMouseEventResult | undefined;

interface Hooks {
  active(): boolean;
  invalidated(component: NativeMarkdown): void;
  render(component: NativeMarkdown, width: number): readonly string[];
  token(component: NativeMarkdown, token: Token, width: number, next?: string, style?: unknown): string[];
  inline(component: NativeMarkdown, tokens: Token[], style?: unknown): string;
  click(component: NativeMarkdown, event: TuiMouseEvent): boolean;
}

function assertTuiApis(tui: Tui, version: string): void {
  if (
    !hasMethods(tui, [
      "Markdown",
      "Box",
      "Text",
      "Image",
      "visibleWidth",
      "wrapTextWithAnsi",
      "truncateToWidth",
      "sliceByColumn",
      "stripTerminalSequences",
      "getCapabilities",
      "getCellDimensions",
      "getTerminalColorMode",
      "renderLatex",
      "foregroundAnsi",
      "backgroundAnsi",
      "rgbColor",
    ])
  ) {
    throw new Error(`Required TUI APIs are missing in Pi ${version}. Native rendering retained.`);
  }
}

function assertComponentShape(tui: Tui): void {
  const probe = new tui.Markdown("", 0, 0, {} as MarkdownTheme) as unknown as NativeMarkdown;
  if (
    typeof probe.text !== "string" ||
    typeof probe.paddingX !== "number" ||
    typeof probe.paddingY !== "number" ||
    !probe.theme ||
    !probe.options ||
    typeof probe.options !== "object"
  ) {
    throw new Error("The Markdown component shape changed. Native rendering retained.");
  }
}

function unavailable(): never {
  throw new Error("Another renderer is active or the Markdown API changed. Native rendering retained.");
}

export function checkMarkdown(tui: Tui, version: string) {
  assertTuiApis(tui, version);
  // Check all three classes before touching one of them or reading the session's theme.
  if (
    !hasWritableMethods(tui.Box.prototype, ["render"]) ||
    !hasWritableMethods(tui.Text.prototype, ["render"]) ||
    !hasWritableMethods(tui.Markdown.prototype, [
      "render",
      "renderToken",
      "renderInlineTokens",
      "invalidate",
      "applyDefaultStyle",
    ])
  )
    unavailable();
  assertComponentShape(tui);
}

export function bindMarkdown(tui: Tui, options: AdapterOptions, roles: CopyRoles, hooks: Hooks) {
  const prototype = tui.Markdown.prototype as unknown as NativeMarkdown & { handleMouse?: MouseHandler };
  // Capture once: the token hot path should never look up an original method in a proxy.
  const invalidate = prototype.invalidate;
  const native: NativeMethods = {
    render: prototype.render,
    renderToken: prototype.renderToken,
    renderInline: prototype.renderInlineTokens,
    invalidate(this: NativeMarkdown) {
      hooks.invalidated(this);
      invalidate.call(this);
    },
  };
  const patch = patchMethods(prototype, { owner: "adapter", needs: ["applyDefaultStyle"] }, () => ({
    invalidate: native.invalidate,
    render(width) {
      return hooks.active() ? hooks.render(this, width) : native.render.call(this, width);
    },
    renderToken(token, width, next, style) {
      return hooks.active()
        ? hooks.token(this, token, width, next, style)
        : native.renderToken.call(this, token, width, next, style);
    },
    renderInlineTokens(tokens, style) {
      return hooks.active() ? hooks.inline(this, tokens, style) : native.renderInline.call(this, tokens, style);
    },
  }));
  if (!patch) unavailable();
  const surfaces = installSurfaces(tui, options.enabled);
  if (!surfaces) {
    patch.undo();
    unavailable();
  }
  const selection = installSelectionCopy(tui, roles);
  // Pi has no Markdown mouse method yet. Never replace one another extension or a newer Pi adds.
  const click: MouseHandler = function (event) {
    if (event.type === "click" && event.button === "left" && hooks.active() && hooks.click(this, event))
      return { handled: true };
    return undefined;
  };
  const mouse =
    options.openVisual &&
    patchMethods(prototype, { owner: "visual-click", adds: ["handleMouse"] }, () => ({ handleMouse: click }));
  return {
    native,
    surfaces,
    dispose() {
      mouse?.undo();
      selection?.undo();
      surfaces.dispose();
      patch.undo();
    },
  };
}
