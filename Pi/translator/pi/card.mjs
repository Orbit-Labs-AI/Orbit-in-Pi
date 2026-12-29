import { displayLabel, noticeTitle, TOOL } from "../shared/features.mjs";
import { displayText, formatPreview } from "../shared/preview.mjs";

// Pi already shows the English row. Only the Chinese text belongs in the card.
const PROMPT_MARKDOWN = Object.freeze({ preserveOrderedListMarkers: true, preserveBackslashEscapes: true });

const subagentLabel = (data) =>
  data?.subagent
    ? `Subagent ${data.subagent.mode} #${data.subagent.index + 1} · ${data.subagent.agent} · ${data.subagent.toolCallId}`
    : "";

/** A reason that comes from a provider or from Node may end without a full stop. */
export const sentence = (text) => (/[.!?。！？]$/u.test(text) ? text : text + ".");

/** For hosts that draw no cards. */
export function showPreview(data, ctx) {
  const preview = () =>
    (data.subagent ? displayText(subagentLabel(data)) + "\n" : "") +
    (data.subagent && data.direction === "input" && (data.displayText || data.displayError)
      ? displayText(data.displayError || data.displayText)
      : formatPreview(data));
  if (ctx.mode === "rpc" && ctx.hasUI) ctx.ui.notify(preview(), data.error ? "warning" : "info");
  else if (!ctx.hasUI) process.stderr.write(preview() + "\n\n");
}

export function createTranslationCard(
  data,
  { output = false, expanded = false } = {},
  theme,
  { Box, Text, Spacer, Markdown, markdownTheme },
) {
  const box = new Box(1, 1, (line) => theme.bg("customMessageBg", line));
  const line = (color, text) => box.addChild(new Text(theme.fg(color, displayText(text)), 0, 0));
  const markdown = (text, options) =>
    box.addChild(new Markdown(displayText(text), 0, 0, markdownTheme, undefined, options));
  if (!data) {
    line("warning", `${TOOL} record unavailable`);
    return box;
  }
  if (data.subagent) line("dim", subagentLabel(data));
  const answer = output && data.answerStart ? ` · for “${data.answerStart}”` : "";
  if (data.displayError && !data.error) {
    line("warning", `${TOOL} · Input · Chinese task · display only`);
    line("warning", data.displayError);
  } else if (data.error) {
    line("warning", output ? displayLabel("output") + answer : noticeTitle("input", { error: true }));
    line("warning", data.error);
    if (!output && data.original) {
      box.addChild(new Spacer(1));
      markdown(data.original, PROMPT_MARKDOWN);
    }
  } else {
    line(
      "dim",
      !output && data.subagent && data.displayText !== undefined
        ? `${TOOL} · Input · Chinese task · display only`
        : displayLabel(output ? "output" : "input") + answer,
    );
    if (output) markdown(data.translated ?? "");
    else markdown(data.displayText ?? data.original ?? "", PROMPT_MARKDOWN);
  }
  if (expanded) {
    const details = [
      ...(data.reused ? ["Reused from history: no model call"] : []),
      ...(data.model
        ? [`Translator: ${data.model}${data.thinkingLevel ? ` · thinking ${data.thinkingLevel}` : ""}`]
        : []),
      ...(data.requestId ? [`Trace ID: ${data.requestId}`] : []),
      ...(data.traceFile ? [`Local trace: ${data.traceFile}`] : []),
    ];
    if (details.length) box.addChild(new Spacer(1));
    for (const detail of details) line("dim", detail);
  }
  return box;
}
