import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { RexClient, type PaneProgram } from "../kit/rex/client.ts";
import type { SessionUi } from "../kit/session-ui.ts";
import type { Settings } from "../settings.ts";
import type { TaskSummary } from "../tasks/summary.ts";
import { findProgram } from "../terminal/programs.ts";
import { TmuxServer } from "../terminal/tmux.ts";
import { TaskPanes } from "./panes.ts";

const LABEL_LENGTH = 48;

export function paneLabel({ name, taskId }: Pick<TaskSummary, "name" | "taskId">): string {
  const label = name || taskId;
  return `bg: ${label.length > LABEL_LENGTH ? `${label.slice(0, LABEL_LENGTH - 1)}…` : label}`;
}

async function attachProgram(task: TaskSummary, readOnly: boolean): Promise<PaneProgram | undefined> {
  // Rex starts it without the PATH and the variables of this Pi.
  const tmux = findProgram("tmux");
  const terminal = new TmuxServer(task.socketName).terminal(task.sessionName);
  if (!tmux || !(await terminal.hideStatusLine().catch(() => false))) return undefined;
  return {
    label: paneLabel(task),
    command: [tmux, ...terminal.attachArguments(readOnly)],
    env: { TMUX_TMPDIR: process.env.TMUX_TMPDIR ?? null },
  };
}

interface PaneParts {
  readonly pi: Pick<ExtensionAPI, "exec">;
  readonly settings: Settings;
  readonly ui: SessionUi;
}

/** Undefined when Pi does not run in Rex. */
export function panesBesidePi({ pi, settings, ui }: PaneParts): TaskPanes | undefined {
  const rex = RexClient.fromEnvironment((command, args, options) => pi.exec(command, args, options));
  const attach = (task: TaskSummary): Promise<PaneProgram | undefined> =>
    attachProgram(task, settings.get("rex.attach") === "read-only");
  return rex && new TaskPanes(rex, { attach, warn: (message) => ui.notify(message, "warning") });
}
