import { DynamicBorder, getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text, type Component } from "@earendil-works/pi-tui";
import { isRecord } from "../json.ts";
import { plainText } from "../text.ts";

/** As Pi draws its own "Extension Updates". */
export function draw(entry: { data?: unknown }, _options: unknown, theme: Theme): Component | undefined {
  const markdown = isRecord(entry.data) ? entry.data.markdown : undefined;
  if (typeof markdown !== "string" || !markdown.trim()) return undefined;
  const box = new Container();
  const title = theme.bold(theme.fg("accent", "Extension Updates"));
  for (const part of [
    new DynamicBorder(),
    new Text(title, 1, 0),
    new Spacer(1),
    new Markdown(plainText(markdown), 1, 0, getMarkdownTheme()),
    new Spacer(1),
    new DynamicBorder(),
  ])
    box.addChild(part);
  return box;
}
