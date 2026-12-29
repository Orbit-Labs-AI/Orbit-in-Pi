import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { orUndefined } from "../async.ts";
import { plainLine, plainText } from "../kit/text.ts";
import type { SESSION_VARIABLES } from "../protocol.mjs";
import { MAX_TIMEOUT_SECONDS } from "../records/task.ts";
import type { TaskSummary } from "../tasks/summary.ts";
import { KEYS, type Key } from "../terminal/keys.ts";
import { STARTED_ENTRY } from "../transcript/entries.ts";
import type { TaskTool } from "./tool.ts";
import { oneOf, taskValue, toTaskValue } from "./values.ts";
import { taskView } from "./views.ts";

type SessionVariable = (typeof SESSION_VARIABLES)[number];

/** By these a `pi -p` run that is a task knows which session started it, and Pi Metrics counts its cost there. */
function sessionVariables(ctx: ExtensionContext): Record<string, string> {
  const values: Record<SessionVariable, string | undefined> = {
    PI_SESSION_ID: ctx.sessionManager.getSessionId(),
    PI_SESSION_FILE: ctx.sessionManager.getSessionFile(),
    PI_PROVIDER: ctx.model?.provider,
    PI_MODEL: ctx.model?.id,
    PI_REASONING_LEVEL: ctx.thinkingLevel,
  };
  return Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value ? [[name, value]] : [])));
}

/** A link to a folder, such as macOS's /tmp, is a working directory too. */
async function workingDirectory(wanted: string | undefined, project: string): Promise<string> {
  const path = wanted ? resolve(project, wanted) : project;
  const info = await orUndefined(stat(path));
  if (!info?.isDirectory()) throw new Error(`Working directory does not exist or is not a directory: ${path}`);
  await access(path, constants.R_OK | constants.X_OK);
  return path;
}

const startParameters = Type.Object({
  command: Type.String({ minLength: 1, maxLength: 32_768, description: "Shell command to run" }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  cwd: Type.Optional(Type.String({ description: "Absolute path or path relative to Pi's cwd" })),
  timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_TIMEOUT_SECONDS })),
  notifyOnCompletion: Type.Optional(Type.Boolean({ default: true })),
});

export const startTool = (
  pi: Pick<ExtensionAPI, "appendEntry" | "getSettings">,
): TaskTool<typeof startParameters, typeof taskValue, TaskSummary> => ({
  name: "task_start",
  label: "Background Task",
  description:
    "Start a shell command in a persistent tmux-backed background terminal and return immediately with its task ID.",
  promptSnippet: "Start a command in a persistent tmux-backed background terminal",
  promptGuidelines: [
    "Use task_logs with bounded offsets instead of repeatedly requesting full task output; a negative offset reads the end.",
  ],
  parameters: startParameters,
  value: taskValue,
  async run({ args: { cwd, ...args }, tasks, ctx }) {
    const project = await workingDirectory(cwd, ctx.cwd);
    const { shellPath, shellCommandPrefix } = pi.getSettings();
    const task = await tasks.start({
      ...args,
      cwd: project,
      shellPath,
      shellCommandPrefix,
      sessionEnv: sessionVariables(ctx),
    });
    try {
      pi.appendEntry(STARTED_ENTRY, { taskId: task.taskId });
    } catch {
      // The task is this process's all the same; only a later look at the branch misses it.
    }
    return task;
  },
  text: ({ taskId, name, status }) => `Started ${taskId} (${name}); status: ${status}.`,
  toValue: toTaskValue,
  title: ({ name, command }, paint) =>
    `${paint.fg("toolTitle", paint.bold("background"))} ${paint.fg("muted", plainText(name || command))}`,
  view: taskView,
});

const sendParameters = Type.Object({
  taskId: Type.String(),
  text: Type.Optional(Type.String()),
  enter: Type.Optional(Type.Boolean()),
  key: Type.Optional(oneOf(Object.keys(KEYS) as Key[])),
});

export const sendTool: TaskTool<typeof sendParameters, typeof taskValue, TaskSummary> = {
  name: "task_send",
  label: "Task Input",
  description: "Send literal text, Enter, or a supported control/navigation key to a running background task.",
  promptSnippet: "Send literal text or control keys to a running background terminal",
  parameters: sendParameters,
  value: taskValue,
  run: ({ args: { taskId, ...input }, tasks }) => tasks.send(taskId, input),
  text: ({ taskId }) => `Input sent to ${taskId}`,
  toValue: toTaskValue,
  title({ taskId, text, key, enter }, paint) {
    const typed = [...(text === undefined ? [] : [`text ${JSON.stringify(text)}`]), key, enter && "Enter"];
    const title = paint.fg("toolTitle", paint.bold("task input"));
    return `${title} ${paint.fg("accent", plainLine(taskId))} ${paint.fg("dim", plainLine(typed.filter(Boolean).join(" + ")))}`;
  },
  view: taskView,
};

const killParameters = Type.Object({
  taskId: Type.String(),
  force: Type.Optional(Type.Boolean({ default: false })),
});

export const killTool: TaskTool<typeof killParameters, typeof taskValue, TaskSummary> = {
  name: "task_kill",
  label: "Stop Task",
  description: "Stop a task with Ctrl+C, then force it to stop if needed. Set force to skip Ctrl+C.",
  promptSnippet: "Gracefully stop or force-kill a background task",
  annotations: { destructiveHint: true },
  parameters: killParameters,
  value: taskValue,
  run: ({ args: { taskId, force = false }, tasks }) => tasks.stop(taskId, { force }),
  text: ({ taskId, status }) => `${taskId} is ${status}.`,
  toValue: toTaskValue,
  title: ({ taskId, force }, paint) =>
    `${paint.fg("toolTitle", paint.bold(force ? "force stop" : "stop task"))} ${paint.fg("accent", plainLine(taskId))}`,
  view: taskView,
};
