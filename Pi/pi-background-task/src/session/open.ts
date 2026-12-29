import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CompletionNotices } from "../completions/notices.ts";
import { lazy } from "../kit/lazy.ts";
import type { SessionUi } from "../kit/session-ui.ts";
import type { TaskPanes } from "../panes/panes.ts";
import type { Settings } from "../settings.ts";
import { TaskRegistry } from "../tasks/registry.ts";
import type { TaskSummary } from "../tasks/summary.ts";
import { startedTasks } from "../transcript/branch.ts";
import { STATUS_KEY } from "../transcript/entries.ts";
import { statusLine } from "../transcript/look.ts";
import { instanceId, startedProjects } from "./process.ts";
import type { TaskTray } from "./tray.ts";

const trayModule = lazy(() => import("./tray.ts"), "tui");

interface OpenOptions {
  readonly pi: Pick<ExtensionAPI, "sendMessage">;
  readonly ui: SessionUi;
  readonly ctx: ExtensionContext;
  readonly settings: Settings;
  started(task: TaskSummary): void;
  panes(): Promise<TaskPanes | undefined>;
}

/** A session's registry, completion messages and task row. */
export class OpenTasks {
  readonly project: string;
  readonly registry: TaskRegistry;
  readonly notices: CompletionNotices;
  tray?: TaskTray;

  private constructor({ pi, ctx }: OpenOptions) {
    const { sessionManager, cwd } = ctx;
    this.project = cwd;
    this.registry = new TaskRegistry({
      project: cwd,
      instanceId: instanceId(),
      sessionId: sessionManager.getSessionId(),
      branch: () => startedTasks(sessionManager),
      trusted: ctx.isProjectTrusted(),
    });
    this.notices = new CompletionNotices(pi, this.registry, ctx);
  }

  static async open(options: OpenOptions): Promise<OpenTasks> {
    const open = new OpenTasks(options);
    const { ctx, settings, panes } = options;
    try {
      if (ctx.mode === "tui") {
        const { TaskTray } = await trayModule();
        open.tray = new TaskTray({ ctx, tasks: open.registry, closeKey: settings.get("keys.tasks"), panes });
      }
      await open.registry.open();
      await open.notices.catchUp();
    } catch (error) {
      open.dispose();
      throw error;
    }
    open.#show(options);
    return open;
  }

  dispose(): void {
    this.tray?.dispose();
    this.notices.dispose();
    this.registry.dispose();
  }

  #show({ ctx, ui, started }: OpenOptions): void {
    this.registry.once("starting", () => startedProjects().add(this.project));
    this.registry.on("started", started);
    this.tray?.refresh();
    if (ctx.mode !== "rpc") return;
    const count = (): void => ui.status(STATUS_KEY, statusLine(this.registry.liveCount()));
    this.registry.on("changed", count);
    count();
  }
}
