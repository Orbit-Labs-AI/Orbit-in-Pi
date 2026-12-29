import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
  ToolNamespace,
} from "@earendil-works/pi-coding-agent";
import type { Static, TSchema } from "typebox";
import { unlessStopped } from "../async.ts";
import { plainText } from "../kit/text.ts";
import type { TaskRegistry } from "../tasks/registry.ts";
import type { Paint } from "../transcript/look.ts";
import { toolText } from "../transcript/render.ts";
import type { View } from "./views.ts";

/** Codemode scripts and tool search reach the tools through it; they take no space in a request. */
const TASK_NAMESPACE: ToolNamespace = {
  name: "background_tasks",
  description: "Start, wait on, inspect logs of, send input to, and stop persistent tmux background tasks.",
};

interface ToolCall<A> {
  readonly args: A;
  readonly tasks: TaskRegistry;
  readonly ctx: ExtensionToolContext;
  readonly signal: AbortSignal | undefined;
}

type Declared<P extends TSchema> = Pick<
  ToolDefinition<P>,
  "name" | "label" | "description" | "promptSnippet" | "promptGuidelines" | "executionMode" | "annotations"
>;

/** One tool: what it does, and how its result reads to the model, to a codemode script and to the user. */
export interface TaskTool<P extends TSchema, V extends TSchema, D> extends Declared<P> {
  readonly parameters: P;
  readonly value: V;
  run(call: ToolCall<Static<P>>): Promise<D>;
  text(details: D): string;
  /** For a codemode script, which would search the text for the task's id otherwise. */
  toValue(details: D): Static<V>;
  title(args: Static<P>, paint: Paint): string;
  readonly view: View;
  progress?(args: Static<P>): { text: string; details: unknown };
}

export function registerTaskTool<P extends TSchema, V extends TSchema, D>(
  pi: Pick<ExtensionAPI, "registerTool">,
  tasks: () => Promise<TaskRegistry>,
  tool: TaskTool<P, V, D>,
): void {
  const { run, text, toValue, title, view, progress, value, ...declared } = tool;
  pi.registerTool<P, unknown>({
    ...declared,
    exposure: "deferred",
    namespace: TASK_NAMESPACE,
    outputSchema: value,
    async execute(_id, args, signal, onUpdate, ctx) {
      signal?.throwIfAborted();
      if (progress && onUpdate) {
        const update = progress(args);
        onUpdate({ content: [{ type: "text", text: update.text }], details: update.details });
      }
      const called = tasks().then((registry) => {
        signal?.throwIfAborted();
        return run({ args, tasks: registry, ctx, signal });
      });
      const details = await unlessStopped(called, signal);
      const content = [{ type: "text" as const, text: text(details) }];
      return { content, details, structuredContent: toValue(details) };
    },
    renderCall: (args, theme, context) =>
      toolText(context?.argsComplete === false ? theme.fg("toolTitle", tool.label) : title(args, theme), context),
    renderResult({ content: [first], details }, { expanded, isPartial }, theme, context) {
      if (isPartial && view.waiting) return toolText(view.waiting(theme), context);
      const said = first?.type === "text" ? first.text : "";
      return toolText(view.draw(details, theme, expanded) ?? theme.fg("muted", plainText(said)), context);
    },
  });
}
