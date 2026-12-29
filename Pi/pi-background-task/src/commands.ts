import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "./identity.ts";
import { CommandHub, notify, UsageError, type Say, type Subcommand } from "./kit/command/hub.ts";
import { lazy } from "./kit/lazy.ts";
import { confirmChange } from "./kit/lifecycle/interaction.ts";
import { maintenanceCommands, type PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { dataDirectory, slash } from "./kit/package.ts";
import { settingsCommands } from "./kit/settings/commands.ts";
import { plural } from "./kit/text.ts";
import type { TaskPanes } from "./panes/panes.ts";
import { hasEnded, isLive } from "./records/task.ts";
import type { TaskSession } from "./session/session.ts";
import type { Settings } from "./settings.ts";
import type { TaskSummary } from "./tasks/summary.ts";
import { writeOutput } from "./transcript/entries.ts";

const dashboardModule = lazy(() => import("./dashboard/dashboard.ts"), "tui");

type Pi = Pick<ExtensionAPI, "appendEntry" | "registerCommand" | "getActiveTools">;

interface CommandParts {
  readonly settings: Settings;
  readonly lifecycle: PackageLifecycle;
  readonly session: TaskSession;
}

const ALIASES = { "bg-tasks": "tasks", "bg-attach": "attach", "bg-clear": "clear", "bg-panes": "panes" };

const lines = (tasks: readonly TaskSummary[]): string =>
  tasks.map((task) => `${task.status.padEnd(11)} ${task.taskId} ${task.name}`).join("\n") || "No background tasks.";

const showTasks = (pi: Pi, { session, settings }: CommandParts): Subcommand => ({
  name: "tasks",
  takes: "[all]",
  about: "The live panel of the current branch's tasks; all shows the project's history",
  run: async ({ words: [which = "", ...extra] }, ctx) => {
    if (extra.length || !["", "all", "--all"].includes(which))
      throw new UsageError(`Usage: ${slash(IDENTITY, "tasks")} [all]`);
    const scope = ["all", "--all"].includes(which) ? "all" : "session";
    if (ctx.mode !== "tui") {
      writeOutput(pi, "Background Tasks", lines(await (await session.tasks()).list(scope)));
      return;
    }
    const { showDashboard } = await dashboardModule();
    await showDashboard(ctx.ui, await session.tasks(), { scope, closeKey: settings.get("keys.tasks") });
  },
});

const attach = (pi: Pi, { session }: CommandParts): Subcommand => ({
  name: "attach",
  takes: "<taskId>",
  about: "Print the tmux command that attaches to a running task",
  complete: async (words) => {
    const tasks = words.length ? [] : await (await session.tasks()).list();
    return tasks.flatMap(({ attachCommand, taskId, name }) => (attachCommand ? { word: taskId, about: name } : []));
  },
  run: async ({ words: [taskId, ...extra] }) => {
    if (!taskId || extra.length) throw new UsageError(`Usage: ${slash(IDENTITY, "attach")} <taskId>`);
    const task = await (await session.tasks()).get(taskId);
    if (!task.attachCommand)
      throw new UsageError(
        task.status === "unknown"
          ? "Cannot attach to a task owned by another Pi instance"
          : `Task is not running: ${taskId}`,
      );
    writeOutput(pi, `Attach ${task.name}`, task.attachCommand);
  },
});

const clear = ({ session }: CommandParts, say: Say): Subcommand => ({
  name: "clear",
  about: "Delete the finished task records of the current branch",
  run: async ({ text }, ctx) => {
    if (text) throw new UsageError(`Usage: ${slash(IDENTITY, "clear")}`);
    if (!ctx.hasUI) throw new UsageError(`${slash(IDENTITY, "clear")} needs someone to confirm the deletion`);
    const tasks = await session.tasks();
    const finished = (await tasks.list()).filter(({ status }) => hasEnded(status));
    if (!finished.length) {
      say(ctx, "No finished background tasks to clear");
      return;
    }
    const question = `Delete ${plural(finished.length, "finished task record")} and their logs?`;
    if (!(await confirmChange(ctx, "Clear background task history?", question))) return;
    const count = await tasks.clear(new Set(finished.map(({ taskId }) => taskId)));
    say(ctx, `Cleared ${plural(count, "background task record")}`);
  },
});

interface PaneAction {
  readonly about: string;
  run(parts: CommandParts): string | Promise<string>;
}

async function insideRex({ session }: CommandParts): Promise<TaskPanes> {
  const panes = await session.panes();
  if (!panes) throw new UsageError("Pi is not running in a Rex terminal.");
  return panes;
}

async function paneStatus({ session, settings }: CommandParts): Promise<string> {
  const panes = await session.panes();
  const open = panes ? `${plural(await panes.count(), "task pane")} open` : "not running inside Rex";
  return `Automatic panes ${settings.shown("rex.panes")}, ${settings.shown("rex.attach")}; ${open}.`;
}

const PANE_ACTIONS: Readonly<Record<string, PaneAction>> = {
  open: {
    about: "Open panes for running tasks that have none",
    run: async (parts) => {
      const panes = await insideRex(parts);
      const tasks = await (await parts.session.tasks()).list("all");
      const running = tasks.filter(({ status }) => !hasEnded(status)).reverse();
      if (!running.length) return "No running background tasks in this project.";
      const opened = await panes.openAll(running);
      return `Opened ${plural(opened, "task pane")} for ${plural(running.length, "running task")}.`;
    },
  },
  close: {
    about: "Close the task panes; the tasks keep running",
    run: async (parts) =>
      `Closed ${plural(await (await insideRex(parts)).closeAll(), "task pane")}; the tasks keep running.`,
  },
  on: {
    about: "Open a pane automatically for every new task",
    run: ({ settings }) => {
      settings.set("rex.panes", true);
      return "Automatic task panes are on.";
    },
  },
  off: {
    about: "Stop opening panes automatically",
    run: ({ settings }) => {
      settings.set("rex.panes", false);
      return "Automatic task panes are off.";
    },
  },
  ro: {
    about: "Attach new panes read-only",
    run: ({ settings }) => {
      settings.set("rex.attach", "read-only");
      return "New task panes attach read-only.";
    },
  },
  rw: {
    about: "Attach new panes interactively",
    run: ({ settings }) => {
      settings.set("rex.attach", "interactive");
      return "New task panes attach interactively.";
    },
  },
  status: { about: "Show the pane settings and the open panes", run: paneStatus },
};
const PANE_ACTION_NAMES = `[${Object.keys(PANE_ACTIONS).join("|")}]`;

const panes = (parts: CommandParts, say: Say): Subcommand => ({
  name: "panes",
  takes: PANE_ACTION_NAMES,
  about: "Rex panes that show running tasks",
  complete: (words) =>
    words.length ? undefined : Object.entries(PANE_ACTIONS).map(([word, { about }]) => ({ word, about })),
  run: async ({ words: [name = "open", ...extra] }, ctx) => {
    const key = name.toLowerCase();
    const action = Object.hasOwn(PANE_ACTIONS, key) ? PANE_ACTIONS[key] : undefined;
    if (!action || extra.length) throw new UsageError(`Usage: ${slash(IDENTITY, "panes")} ${PANE_ACTION_NAMES}`);
    say(ctx, await action.run(parts));
  },
});

function modelAccess(pi: Pi): string {
  const active = pi.getActiveTools();
  const discovery = active.filter((name) => name === "codemode" || name === "tool_search");
  if (discovery.length) return `Model: background tasks via ${discovery.join(" and ")}.`;
  if (active.includes("task_start")) return "Model: task_start is active directly.";
  return "Model: enable codemode or tool_search to discover background tasks (pi --tools +codemode).";
}

const status = (pi: Pi, parts: CommandParts, say: Say): Subcommand => ({
  name: "status",
  about: "Version, settings and task counts",
  run: async (_input, ctx) => {
    const { settings, session } = parts;
    const tasks = await (await session.tasks()).list();
    const running = tasks.filter((task) => isLive(task.status)).length;
    const report = [
      `${IDENTITY.product} ${IDENTITY.version}`,
      `${plural(running, "running task")}, ${plural(tasks.length - running, "other task")} on this branch`,
      modelAccess(pi),
      `Rex panes: ${await paneStatus(parts)}`,
      "Settings:",
      ...settings.keys.map((key) => `  ${key} = ${settings.shown(key)} (${settings.source(key)})`),
      ...settings.warnings.map((warning) => `Warning: ${warning}`),
    ];
    say(ctx, report.join("\n"));
  },
});

export function registerCommands(pi: Pi, parts: CommandParts): void {
  const { settings, lifecycle, session } = parts;
  const say: Say = (ctx, message, level) => {
    if (ctx.hasUI) {
      notify(ctx, message, level);
      return;
    }
    const [title = "", ...body] = message.split("\n");
    writeOutput(pi, title, body.join("\n"));
  };
  const about = "Background tasks: panel, panes, settings, update and uninstall";
  const hub = new CommandHub({ identity: IDENTITY, about, bare: "tasks", say }, [
    showTasks(pi, parts),
    attach(pi, parts),
    clear(parts, say),
    panes(parts, say),
    status(pi, parts, say),
    ...settingsCommands(settings, { identity: IDENTITY, say }),
    ...maintenanceCommands(lifecycle, {
      plan: () => ({
        paths: [dataDirectory(lifecycle.agentDir, IDENTITY)],
        notes: ["Task records in each project's .pi/background-tasks/ stay; delete them when you no longer need them."],
        stop: () => session.stopEverything(),
        freeze: () => settings.freeze(),
      }),
    }),
  ]);
  hub.register(pi);
  if (!settings.get("commands.aliases")) return;
  for (const [alias, subcommand] of Object.entries(ALIASES)) hub.registerAlias(pi, alias, subcommand);
}
