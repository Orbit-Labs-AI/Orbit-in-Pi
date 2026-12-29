import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Box, Component } from "@earendil-works/pi-tui";
import { lazy } from "../kit/lazy.ts";
import { formatDuration, plainLine, plainText } from "../kit/text.ts";
import { isTaskLine, type TaskLine } from "../tasks/summary.ts";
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

/** `failed build · exit 1 · 1m 40s`; unfolded also with the ID that tools and commands take. */
function ending(theme: Theme, { durationMs, exitCode, name, status, taskId }: TaskLine, expanded: boolean): string {
  const facts = [
    ...(typeof exitCode === "number" && exitCode !== 0 ? [`exit ${exitCode}`] : []),
    ...(typeof durationMs === "number" ? [formatDuration(durationMs)] : []),
    ...(expanded ? [plainLine(taskId)] : []),
  ];
  const task = `${word(theme, status)} ${theme.fg("muted", plainLine(name))}`;
  return [task, ...facts.map((fact) => theme.fg("dim", fact))].join(theme.fg("dim", " · "));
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
  pi.registerMessageRenderer<CompletionDetails>(COMPLETION_MESSAGE, ({ details }, { expanded }, theme) => {
    if (!Array.isArray(details?.tasks)) return undefined;
    const lines = details.tasks.filter(isTaskLine).map((task) => ending(theme, task, expanded));
    if (!lines.length) return undefined;
    return block(theme, "Background tasks finished", lines);
  });
  pi.registerEntryRenderer<OutputEntry>(OUTPUT_ENTRY, ({ data }, _options, theme) =>
    typeof data?.title === "string" && typeof data.body === "string"
      ? block(theme, plainLine(data.title), data.body ? [theme.fg("muted", plainText(data.body))] : [])
      : undefined,
  );
}
