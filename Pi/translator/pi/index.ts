import {
  getMarkdownTheme,
  InteractiveMode,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  Box,
  Editor,
  Input,
  Markdown,
  SelectList,
  SettingsList,
  Spacer,
  Text,
  decodeKittyPrintable,
  fuzzyFilter,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { pluginEntry } from "../src/kit/entry.ts";
import { definePackage } from "../src/kit/package.ts";
// Use Pi’s loader throughout: native ESM caching would keep old dependencies across /reload.
const { createInputHandler, ENTRY_TYPE, QUEUE_KEY } = require("./input.mjs");
const { createOutputHandler, OUTPUT_ENTRY_TYPE } = require("./output.mjs");
const { createStoredAnswers } = require("./answers.mjs");
const { createSubagentHandler, SUBAGENT_INPUT_ENTRY_TYPE } = require("./subagents.mjs");
const { childHandoff } = require("./handoff.mjs");
const { originalsInEditor, originalsInHistory } = require("./history.mjs");
const { createTranslationCard } = require("./card.mjs");
const { createControls } = require("./controls.mjs");
const { createUsageAccounting } = require("./usage.mjs");
const { createToggleWidget } = require("./widget.mjs");
const { createSettingsPanel } = require("./settings.mjs");

interface TranslationEntry {
  original: string;
  translated?: string;
  error?: string;
  model?: string;
  thinkingLevel?: string;
  requestId?: string;
  traceFile?: string;
  submitted?: string;
  reused?: boolean;
  direction?: string;
  displayText?: string;
  displayError?: string;
  answerStart?: string;
  subagent?: { toolCallId: string; parentToolCallId?: string; mode: string; index: number; agent: string };
}

const identity = definePackage(import.meta.url, {
  product: "Translator",
  command: "translator",
  dataDir: "translator",
});
export default pluginEntry(identity, translator);

function translator(pi: ExtensionAPI): void {
  // Unattended runs must bypass registration even when the config cannot be read.
  if (process.env.TRANSLATOR_PI_BYPASS === "1") return;

  for (const type of [ENTRY_TYPE, OUTPUT_ENTRY_TYPE, SUBAGENT_INPUT_ENTRY_TYPE])
    pi.registerEntryRenderer<TranslationEntry>(type, (entry, { expanded }, theme) =>
      createTranslationCard(entry.data, { output: type === OUTPUT_ENTRY_TYPE, expanded }, theme, {
        Box,
        Text,
        Spacer,
        Markdown,
        markdownTheme: getMarkdownTheme(),
      }),
    );
  const usage = createUsageAccounting(pi);
  const controls = createControls(pi, {
    getUsage: (ctx: ExtensionContext) => usage.summary(ctx),
    createWidget: (tui: unknown, theme: unknown, options: unknown) =>
      createToggleWidget(tui, theme, options, { visibleWidth, truncateToWidth }),
    createPanel: (tui: unknown, theme: unknown, keybindings: unknown, options: unknown) =>
      createSettingsPanel(tui, theme, keybindings, options, {
        SettingsList,
        SelectList,
        Input,
        decodeKittyPrintable,
        fuzzyFilter,
        matchesKey,
        truncateToWidth,
      }),
    cancelTranslations,
  });
  const accounting = { ...controls, usage };
  const input = createInputHandler(pi, accounting);
  const output = createOutputHandler(pi, accounting);
  const subagents = createSubagentHandler(pi, output, accounting);
  const handoff = childHandoff();
  input.nested = handoff.input;
  output.ownedByParent = handoff.output;
  // Only the prepared handoff identifies child tasks; an inherited parent PID alone cannot.
  const originals = originalsInHistory(Editor, InteractiveMode);
  const editorOriginals = originalsInEditor(Editor);
  let unlisten: (() => void) | undefined;
  input.onDelivered = (data: TranslationEntry) =>
    originals.remember([{ type: "custom", customType: ENTRY_TYPE, data: { ...data, status: "translated" } }]);
  pi.on("session_start", (event, ctx) => {
    originals.remember(ctx.sessionManager.getEntries());
    if (event.reason === "fork") editorOriginals.moved();
    unlisten?.();
    unlisten = undefined;
    if (ctx.mode === "tui" && ctx.hasUI) {
      unlisten = ctx.ui.onTerminalInput?.(() => {
        input.afterKey(ctx);
        return undefined;
      });
    }
  });
  pi.on("input", input);
  pi.on("message_start", input.messageStart);
  pi.on("message_end", input.messageEnd);
  // Pi persists user messages after message_end. Attach the card at the next ordered boundary.
  pi.on("before_provider_request", (_event, ctx) => input.flush(ctx));
  pi.on("agent_end", (_event, ctx) => input.flush(ctx));
  pi.on("agent_settled", input.settled);
  const answers = createStoredAnswers(output);
  pi.on("message_end", answers.messageEnd);
  pi.on("turn_start", answers.turnStart);
  pi.on("agent_end", answers.agentEnd);
  pi.on("tool_call", subagents.toolCall);
  pi.on("tool_execution_end", subagents.toolEnd);
  const clearStatuses = (ctx: ExtensionContext) => {
    try {
      if (ctx.hasUI) {
        ctx.ui.setStatus(ENTRY_TYPE, undefined);
        ctx.ui.setStatus(OUTPUT_ENTRY_TYPE, undefined);
        ctx.ui.setStatus(SUBAGENT_INPUT_ENTRY_TYPE, undefined);
        ctx.ui.setWidget(QUEUE_KEY, undefined);
      }
    } catch {
      /* A stale UI must not keep a translation alive. */
    }
  };
  const invalidateTranslations = (ctx: ExtensionContext) => {
    usage.invalidate();
    input.invalidate();
    output.invalidate();
    subagents.invalidate();
    clearStatuses(ctx);
  };
  // Invalidate before navigation so late results cannot land on another branch.
  pi.on("session_before_switch", (event, ctx) => {
    originals.rememberFile(event.targetSessionFile);
    invalidateTranslations(ctx);
  });
  pi.on("session_before_fork", (event, ctx) => {
    editorOriginals.arm(ctx, event.entryId);
    invalidateTranslations(ctx);
  });
  pi.on("session_before_tree", (event, ctx) => {
    editorOriginals.arm(ctx, event.preparation?.targetId);
    invalidateTranslations(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    invalidateTranslations(ctx);
    editorOriginals.moved();
  });
  pi.on("session_shutdown", (_event, ctx) => {
    unlisten?.();
    usage.dispose();
    input.dispose();
    output.dispose();
    subagents.dispose();
    clearStatuses(ctx);
  });
  // Idle input has no turn signal, and completed answers outlive the turn.
  function cancelTranslations(ctx: ExtensionContext) {
    const tasks = subagents.cancel();
    const inputs = input.cancel() + tasks.inputs,
      outputs = Math.max(output.cancel(), tasks.outputs);
    try {
      const messages = [
        ...(inputs ? [`Cancelled ${inputs} input translation(s). Prompt/task NOT sent.`] : []),
        ...(outputs ? [`Cancelled ${outputs} output translation(s). Original answer retained.`] : []),
      ];
      if (ctx.hasUI) ctx.ui.notify(messages.join(" ") || "No pending translations.", "info");
    } catch {
      /* Cancellation must succeed even if the UI has been removed. */
    }
  }
  pi.registerShortcut("ctrl+alt+c", {
    description: "Cancel pending input and output translations",
    handler: async (ctx) => cancelTranslations(ctx),
  });
}
