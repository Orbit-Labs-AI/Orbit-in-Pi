import { clampThinkingLevel, retryAssistantCall } from "@earendil-works/pi-ai";
import {
  AgentSession,
  CustomEditor,
  getMarkdownTheme,
  keyText,
  InteractiveMode,
  parseSkillBlock,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Box,
  Container,
  Editor,
  Markdown,
  Spacer,
  Text,
  TruncatedText,
  getKeybindings,
  type TUI,
} from "@earendil-works/pi-tui";
import { pluginEntry } from "../src/kit/entry.ts";
import { definePackage } from "../src/kit/package.ts";
import { hasExpander, hasReplyHead, onPromptExpanded } from "../src/kit/prompt.ts";
// Use Pi’s loader throughout: native ESM caching would keep old dependencies across /reload.
const { createInputHandler, ENTRY_TYPE, QUEUE_KEY } = require("./input.mjs");
const { createOutputHandler, OUTPUT_ENTRY_TYPE } = require("./output.mjs");
const { createStoredAnswers } = require("./answers.mjs");
const { createSubagentHandler, SUBAGENT_INPUT_ENTRY_TYPE } = require("./subagents.mjs");
const { childHandoff } = require("./handoff.mjs");
const { originalsInEditor, originalsInHistory, steerLatePrompts } = require("./history.mjs");
const { createTranslationCard } = require("./card.mjs");
const { createControls } = require("./controls.mjs");
const { createModelCalls } = require("./model.mjs");
const { createScope } = require("./scope.mjs");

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
const entry = pluginEntry(identity, translator);
export default function load(pi: ExtensionAPI): ReturnType<typeof entry> {
  // Unattended runs must bypass registration even when the config cannot be read.
  if (process.env.TRANSLATOR_PI_BYPASS === "1") return;
  return entry(pi);
}

function translator(pi: ExtensionAPI): void {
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
  const calls = createModelCalls(pi, {
    clampThinkingLevel,
    retryAssistantCall,
    // Pi's settings hold what the user set. The manager adds Pi's defaults.
    retryPolicy: () => SettingsManager.inMemory(pi.getSettings()).getRetrySettings(),
  });
  const scope = createScope();
  const controls = createControls(pi, {
    scope,
    calls,
    createWidget: (tui: unknown, theme: unknown, options: unknown) =>
      require("./widget.mjs").createToggleWidget(tui, theme, options),
    showSettings: async (ctx: ExtensionContext, options: unknown) => {
      const { showPanel } = await import("../src/kit/layout/show.ts");
      return require("./settings.mjs").showSettings(ctx, options, showPanel);
    },
    cancelTranslations,
  });
  const composer = originalsInHistory(Editor, InteractiveMode);
  const shared = { ...controls, scope, calls };
  const input = createInputHandler(pi, {
    ...shared,
    composer,
    parseSkillBlock,
    interruptKey: () => keyText("app.interrupt"),
    // One row for each prompt, however long it is, as Pi shows its own queue.
    queueWidget: (rows: string[]) => (_tui: TUI, theme: Theme) => {
      const list = new Container();
      for (const row of rows) list.addChild(new TruncatedText(theme.fg("dim", row), 1, 0));
      return list;
    },
  });
  const output = createOutputHandler(pi, shared);
  const subagents = createSubagentHandler(pi, output, shared);
  const handoff = childHandoff();
  // Only the prepared handoff identifies child tasks; an inherited parent PID alone cannot.
  input.nested = handoff.input;
  output.ownedByParent = handoff.output;
  const editorOriginals = originalsInEditor(Editor);
  let unhook: (() => void) | undefined;
  pi.on("agent_start", input.started);
  pi.on("session_start", (event, ctx) => {
    composer.keepExpanded = hasExpander(pi) ? hasReplyHead : undefined;
    if (event.reason === "fork") editorOriginals.moved();
    unhook?.();
    unhook = undefined;
    if (ctx.mode === "tui" && ctx.hasUI) {
      const unsteer = steerLatePrompts(AgentSession);
      const unlisten = ctx.ui.onTerminalInput?.((data) => {
        if (getKeybindings().matches(data, "app.interrupt")) {
          const editor = composer.focused(ctx);
          if (editor instanceof CustomEditor && !editor.isShowingAutocomplete() && input.takeBack(ctx))
            return { consume: true };
        }
        input.afterKey(ctx);
        return undefined;
      });
      unhook = () => {
        unsteer?.();
        unlisten?.();
      };
    }
  });
  onPromptExpanded(pi, input);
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
        ctx.ui.setStatus(OUTPUT_ENTRY_TYPE, undefined);
        ctx.ui.setStatus(SUBAGENT_INPUT_ENTRY_TYPE, undefined);
        ctx.ui.setWidget(QUEUE_KEY, undefined);
      }
    } catch {
      /* A stale UI must not keep a translation alive. */
    }
  };
  scope.onLeave(clearStatuses);
  // Invalidate before navigation so late results cannot land on another branch.
  pi.on("session_before_switch", (_event, ctx) => scope.move(ctx));
  pi.on("session_before_fork", (event, ctx) => {
    const unsent = input.cancel(ctx) ? ctx.ui.getEditorText() : undefined;
    editorOriginals.arm(ctx, event.entryId, unsent);
    scope.move(ctx);
  });
  pi.on("session_before_tree", (event, ctx) => {
    editorOriginals.arm(ctx, event.preparation?.targetId);
    scope.move(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    scope.move(ctx);
    editorOriginals.moved();
  });
  pi.on("session_shutdown", async (_event, ctx) => {
    try {
      unhook?.();
      scope.dispose(ctx);
    } finally {
      composer.dispose();
      editorOriginals.dispose();
    }
    // Afterwards this session takes nothing any more, and what the requests cut off here have cost would be on no bill.
    await calls.ended();
  });
  // Idle input has no turn signal, and completed answers outlive the turn.
  function cancelTranslations(ctx: ExtensionContext) {
    const tasks = subagents.cancel();
    // Each of them says in a card of its own that it was cancelled.
    if (input.cancel(ctx) + output.cancel() + tasks.inputs + tasks.outputs) return;
    try {
      if (ctx.hasUI) ctx.ui.notify("No pending translations.", "info");
    } catch {
      /* Cancellation must succeed even if the UI has been removed. */
    }
  }
}
