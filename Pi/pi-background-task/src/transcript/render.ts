import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Box, Component } from "@earendil-works/pi-tui";
import { lazy } from "../kit/lazy.ts";
import { plainLine, plainText } from "../kit/text.ts";
import { isTaskLine } from "../tasks/summary.ts";
import { COMPLETION_MESSAGE, OUTPUT_ENTRY, type CompletionDetails, type OutputEntry } from "./entries.ts";
import { word } from "./look.ts";

type Widgets = typeof import("@earendil-works/pi-tui");
let widgets: Widgets | undefined;
const load = lazy(async () => (widgets = await import("@earendil-works/pi-tui")), "tui");

export function toolText(content: string, ctx: { invalidate(): void }): Component {
  if (widgets) return new widgets.Text(content, 0, 0);
  // An old tool row can be asked to draw before session_start.
  void load()
    .then(() => ctx.invalidate())
    .catch(() => undefined);
  return { render: () => [], invalidate() {} };
}

export async function registerRenderers(
  pi: Pick<ExtensionAPI, "registerMessageRenderer" | "registerEntryRenderer">,
): Promise<void> {
  const { Box, Text } = await load();
  function block(theme: Theme, title: string, lines: readonly string[]): Box {
    const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
    for (const line of [theme.fg("accent", theme.bold(title)), ...lines]) box.addChild(new Text(line, 0, 0));
    return box;
  }
  pi.registerMessageRenderer<CompletionDetails>(COMPLETION_MESSAGE, ({ details }, _options, theme) => {
    if (!Array.isArray(details?.tasks)) return undefined;
    const lines = details.tasks
      .filter(isTaskLine)
      .map(
        ({ status, name, taskId }) =>
          `${word(theme, status)} ${theme.fg("muted", plainLine(name))} ${theme.fg("dim", plainLine(taskId))}`,
      );
    if (!lines.length) return undefined;
    return block(theme, "Background tasks finished", lines);
  });
  pi.registerEntryRenderer<OutputEntry>(OUTPUT_ENTRY, ({ data }, _options, theme) =>
    typeof data?.title === "string" && typeof data.body === "string"
      ? block(theme, plainLine(data.title), data.body ? [theme.fg("muted", plainText(data.body))] : [])
      : undefined,
  );
}
