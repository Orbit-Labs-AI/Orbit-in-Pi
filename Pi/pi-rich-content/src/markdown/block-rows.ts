import { Markdown, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { ShownText } from "../host/selections.ts";
import type { Token } from "./layout.ts";
import type { NativeMarkdown } from "./render-frame.ts";

interface Start {
  readonly token: Token;
  readonly first: number;
}

/** Read only what Pi kept for this width. A repeated raw block can have a different trailing space. */
function cached(component: NativeMarkdown, count: number): Start[] | undefined {
  const blocks = component.blocks?.deref();
  const tokens = component.cachedTokens?.deref()?.tokens;
  if (!(blocks instanceof Map) || !tokens) return;
  const starts: Start[] = [];
  let first = component.paddingY;
  for (const [i, token] of tokens.entries()) {
    const block: unknown = blocks.get(token.raw);
    if (
      !block ||
      typeof block !== "object" ||
      !("lines" in block) ||
      !Array.isArray(block.lines) ||
      !("nextTokenType" in block) ||
      block.nextTokenType !== tokens[i + 1]?.type
    )
      return;
    if (block.lines.length) starts.push({ token, first });
    first += block.lines.length;
  }
  return first + component.paddingY === count ? starts : undefined;
}

/** Pi holds its blocks weakly. Measure a collected answer on demand, never a transcript, and never touch its live cache. */
function measure(component: NativeMarkdown, count: number, width: number): Start[] {
  const { text, paddingX, paddingY, theme, defaultTextStyle, options } = component;
  if (!Number.isFinite(width) || width <= 0) return [];
  // SAFETY: the adapter checks the renderer and these members before drawing an answer.
  const reader = new Markdown(text, paddingX, paddingY, theme, defaultTextStyle, options) as unknown as NativeMarkdown;
  const tokens: Token[] = [];
  const draw = reader.renderToken;
  let inside = false;
  reader.renderToken = function (token, width, next, style) {
    if (inside) return draw.call(this, token, width, next, style);
    inside = true;
    try {
      const lines = draw.call(this, token, width, next, style);
      if (lines.length) lines[0] = "\x1b]5378;" + tokens.push(token) + "\x07" + lines[0];
      return lines;
    } finally {
      inside = false;
    }
  };
  const rows = reader.render(width);
  if (rows.length !== count) return [];
  return rows.flatMap((row, first) => {
    const index = /\x1b\]5378;(\d+)\x07/.exec(row)?.[1];
    const token = tokens[Number(index) - 1];
    return token ? [{ first, token }] : [];
  });
}

/** Token boundaries after wrapping. Inter-block space belongs to neither side. */
export function blocksOf({ component, rows, width }: ShownText) {
  // SAFETY: the adapter checks the shape of Pi's Markdown before it draws.
  const native = component as unknown as NativeMarkdown;
  if (typeof native.text !== "string" || !native.options) return [];
  // Pi can invalidate Markdown before the next frame. Use the width of the rows still on screen.
  const starts = cached(native, rows.length) ?? measure(native, rows.length, width);
  return starts.flatMap(({ first, token }, index) => {
    if (token.type === "space" || token.type === "hr") return [];
    let last = (starts[index + 1]?.first ?? rows.length - native.paddingY) - 1;
    while (last > first && !stripTerminalSequences(rows[last]!).trim()) last--;
    return [{ first, last, token }];
  });
}
