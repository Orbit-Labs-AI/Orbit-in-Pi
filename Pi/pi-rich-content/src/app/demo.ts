import { readFileSync } from "node:fs";
import { getMarkdownTheme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { ID_PREFIX, IDENTITY } from "../identity.ts";

type Sample = "overview" | "math" | "blocks" | "inline";

/** Entry types of the display-only samples `/rich demo` inserts; saved sessions hold them. */
const ENTRIES = {
  demo: `${ID_PREFIX}.demo`,
  math: `${ID_PREFIX}.math-demo`,
  blocks: `${ID_PREFIX}.block-demo`,
} as const;
export type DemoName = keyof typeof ENTRIES;

const CARDS = [
  ["Pink · custom/translation card", "customMessageBg"],
  ["Blue · user-style card", "userMessageBg"],
  ["Green · display/tool-result card", "toolSuccessBg"],
] as const;

/** A sample as Markdown, with its picture inside: the demo asks no server for one. */
export function sample(name: Sample): string {
  const text = readFileSync(new URL(`../../assets/demo/${name}.md`, import.meta.url), "utf8");
  if (!text.includes("../demo.png")) return text;
  const picture = readFileSync(new URL("../../assets/demo.png", import.meta.url)).toString("base64");
  return text.replaceAll("../demo.png", `data:image/png;base64,${picture}`);
}

const markdown = (name: Sample, padding = 0): Markdown => new Markdown(sample(name), padding, 0, getMarkdownTheme());

export function registerDemoRenderers(pi: ExtensionAPI): void {
  pi.registerEntryRenderer(ENTRIES.demo, () => markdown("overview", 1));
  pi.registerEntryRenderer(ENTRIES.math, () => markdown("math", 1));
  pi.registerEntryRenderer(ENTRIES.blocks, (_entry, _options, theme) => {
    const cards = new Container();
    for (const [name, color] of CARDS) {
      const box = new Box(1, 1, (line) => theme.bg(color, line));
      box.addChild(new Text(theme.fg("accent", theme.bold(name)), 0, 0));
      box.addChild(new Spacer(1));
      box.addChild(markdown("blocks"));
      cards.addChild(box);
      cards.addChild(new Spacer(1));
    }
    cards.addChild(markdown("inline", 1));
    return cards;
  });
}

export function showDemo(pi: ExtensionAPI, name: DemoName): void {
  pi.appendEntry(ENTRIES[name], { version: IDENTITY.version });
}
