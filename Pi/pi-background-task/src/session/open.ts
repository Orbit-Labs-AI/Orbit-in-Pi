import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CompletionNotices } from "../completions/notices.ts";
import type { SessionUi } from "../kit/session-ui.ts";
import { TaskRegistry } from "../tasks/registry.ts";
import type { TaskSummary } from "../tasks/summary.ts";
import { startedTasks } from "../transcript/branch.ts";
import { STATUS_KEY } from "../transcript/entries.ts";
import { statusLine } from "../transcript/look.ts";
import { instanceId, startedProjects } from "./process.ts";

interface OpenOptions {
  readonly pi: Pick<ExtensionAPI, "sendMessage">;
  readonly ui: SessionUi;
  readonly ctx: ExtensionContext;
  started(task: TaskSummary): void;
}

/** The tasks of a session in use: their registry, the messages about their ends and the status line. */
export class OpenTasks {
  readonly project: string;
  readonly registry: TaskRegistry;
  readonly notices: CompletionNotices;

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
    try {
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
    this.notices.dispose();
    this.registry.dispose();
  }

  #show({ ui, started }: OpenOptions): void {
    const count = (): void => ui.status(STATUS_KEY, statusLine(this.registry.liveCount()));
    this.registry.on("changed", count);
    this.registry.once("starting", () => startedProjects().add(this.project));
    this.registry.on("started", started);
    count();
  }
}
