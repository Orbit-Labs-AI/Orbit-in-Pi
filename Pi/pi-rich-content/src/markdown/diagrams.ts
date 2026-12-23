import type { MarkdownTheme } from "@earendil-works/pi-tui";
import { render } from "grok-mermaid";
import { ByteCache } from "../files/byte-cache.mjs";

type Tui = Pick<typeof import("@earendil-works/pi-tui"), "visibleWidth">;

type Drawing = ReturnType<typeof render>;

// Grok can silently drop labels; retain the source if it inserted an ellipsis.
function drawing(source: string): Drawing | null {
  let art: Drawing | null;
  try {
    art = render(source);
  } catch {
    return null;
  }
  if (
    art &&
    (art.warnings.length ||
      art.plain.some((line) => line.includes("…")) ||
      art.width > 512 ||
      art.plain.length > 160 ||
      art.width * art.plain.length > 40_000)
  )
    return null;
  return art ?? null;
}

function styledSpan(theme: MarkdownTheme, span: { cls?: string; text: string }): string {
  switch (span.cls) {
    case "border":
      return theme.codeBlockBorder(span.text);
    case "edge":
      return theme.heading(span.text);
    case "edgeLabel":
      return theme.quote(span.text);
    case "title":
      return theme.bold(span.text);
    default:
      return span.text;
  }
}

/** Bounded terminal layout only: no browser, SVG execution, or network. */
class DiagramRenderer {
  readonly #cache = new ByteCache<Drawing | null>(128, 2 * 1024 * 1024);

  #art(source: string): Drawing | null {
    const cached = this.#cache.entry(source, false);
    if (cached) return cached.value;
    const art = drawing(source);
    this.#cache.set(
      source,
      art,
      2 * source.length +
        (art ? 4 * art.width * art.plain.length + art.styled.reduce((total, row) => total + row.length * 64, 0) : 0),
    );
    return art;
  }

  render(source: string, width: number, tui: Tui, theme: MarkdownTheme): { lines?: string[]; label: string } {
    if (!source || source.length > 8192 || source.split("\n").length > 160) return { label: "Mermaid · source" };
    const art = this.#art(source);
    if (!art) return { label: "Mermaid · source" };
    if (art.width > width || art.plain.some((line) => tui.visibleWidth(line) > width)) {
      return { label: `Mermaid · source · needs ${art.width} columns` };
    }
    const lines = art.styled.map((row) => row.map((span) => styledSpan(theme, span)).join(""));
    const columns = Math.max(0, ...lines.map((line) => tui.visibleWidth(line)));
    if (columns > width) return { label: `Mermaid · source · needs ${columns} columns` };
    return { lines, label: "Mermaid · diagram" };
  }

  dispose(): void {
    this.#cache.clear();
  }
}

export function createDiagramRenderer(): DiagramRenderer {
  return new DiagramRenderer();
}
