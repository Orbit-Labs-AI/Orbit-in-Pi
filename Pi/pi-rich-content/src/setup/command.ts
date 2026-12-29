import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities } from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import { command, IDENTITY } from "../identity.ts";
import { confirmChange } from "../kit/lifecycle/interaction.ts";
import type { VersionLog } from "../kit/lifecycle/record.ts";
import { errorMessage } from "../kit/text.ts";
import { recordGhostty } from "./ghostty.ts";
import type { runInstallCommand } from "./process.ts";

/** In tmux the viewer's pane is one of tmux, wherever that runs. */
const inRex = (): boolean => !process.env.TMUX && process.env.REX_BLOCK?.startsWith("block:") === true;

/**
 * `/rich setup` reports the terminal and what it can draw, `/rich setup install` offers Ghostty through Homebrew, and
 * `/rich setup rex` the rule by which Rex starts the viewer's pane again.
 */
export class SetupCommand {
  readonly #scope: SessionScope;
  readonly #cancel = new AbortController();
  #running = false;
  #process: ReturnType<typeof runInstallCommand> | undefined;

  constructor(scope: SessionScope) {
    this.#scope = scope;
  }

  async report(): Promise<void> {
    const { surface } = this.#scope;
    const { inspectTerminalSetup } = await import("./setup.ts");
    const terminal = surface.report(surface.mathImages);
    const found = await inspectTerminalSetup();
    this.#scope.notify(
      [
        `${IDENTITY.product} ${IDENTITY.version} · ${terminal.program}`,
        `Pi image protocol: ${getCapabilities().images ?? "none"}; Unicode placeholders: ${terminal.placeholders ? "yes" : "no"}.`,
        `Math path: ${terminal.path}.`,
        terminal.reason,
        ...terminal.setup.map((line, index) => `${index + 1}. ${line}`),
        `Installed compatible terminals: ${found.terminals.map(({ name }) => name).join(", ") || "none found in checked locations"}.`,
        found.reason,
        ...found.guidance,
        ...(found.install ? [`Run ${command("setup install")} to install Ghostty with Homebrew.`] : []),
        "Pages, documents, Mermaid and WebP use an installed Chrome or Chromium in a private headless profile; nothing is downloaded.",
        `If discovery fails, run ${command("set")} render.browser /absolute/path/to/chrome.`,
        ...(await this.#aboutRex()),
      ].join("\n"),
    );
  }

  /** What a restart of Rex means for the viewer's pane that is open, or would open; undefined outside of Rex. */
  async afterRestart(block?: string): Promise<{ trusted: boolean; says: string } | undefined> {
    if (!inRex()) return undefined;
    return (await import("./rex.ts")).afterRestart(this.#scope.exec, block);
  }

  async #aboutRex(): Promise<string[]> {
    const outlook = await this.afterRestart();
    if (!outlook) return [];
    const { TRUST_RULE } = await import("./rex.ts");
    if (outlook.trusted) return [`After a restart: ${outlook.says}, and Pi opens the same page in it.`];
    return [
      `After a restart: ${outlook.says} and opens the same page there. Rex starts only programs again that you trust. To see the viewer's own program there instead, run ${command("setup rex")}: it asks you first and adds this line to Rex's init.lua.`,
      TRUST_RULE,
    ];
  }

  async rex(ctx: ExtensionCommandContext, log: VersionLog, block?: string): Promise<void> {
    const scope = this.#scope;
    if (!inRex())
      return scope.notify(`${command("setup rex")} is for Rex: start Pi in one of its panes first.`, "warning");
    try {
      const { recordRule, trustPane } = await import("./rex.ts");
      const { added, level, message } = await trustPane(
        scope.exec,
        (path, rule) =>
          confirmChange(
            ctx,
            "Let Rex bring the viewer's pane back after a restart?",
            `This line goes to the end of ${path}:\n\n${rule}\n\nRex may then start exactly this program again without asking. All it does is keep the viewer's place until Pi is back. ${command("uninstall")} takes the line out again.`,
          ),
        block,
      );
      if (added) recordRule(log, added);
      scope.notify(message, level);
    } catch (error) {
      scope.notify(`Rex's configuration was not changed: ${errorMessage(error)}`, "warning");
    }
  }

  async install(ctx: ExtensionCommandContext, log: VersionLog): Promise<void> {
    const scope = this.#scope;
    if (this.#running || !ctx.isIdle()) {
      scope.notify("Wait until Pi is idle and any previous setup has finished, then retry.", "warning");
      return;
    }
    this.#running = true;
    let brew = "";
    try {
      const { installationCommand, offerTerminalInstallation } = await import("./install.ts");
      const { status, message, report } = await offerTerminalInstallation({
        signal: this.#cancel.signal,
        confirm: async (recipe) => {
          const approved = await confirmChange(
            ctx,
            "Install optional Ghostty with Homebrew?",
            `${installationCommand(recipe)}\n\nThis downloads an external application and may install Homebrew dependencies. ${command("uninstall")} offers to remove it again. Decline to keep text math and browser preview.`,
          );
          brew = recipe.command;
          return approved && scope.live && ctx.isIdle();
        },
        progress: () =>
          scope.notify(
            "Installing Ghostty (up to 15 minutes). Reload/exit cancels the process; Homebrew may leave partial changes.",
          ),
        run: (program, args, options) => this.#run(program, args, options),
      });
      if (status === "installed" && scope.live) recordGhostty(log, brew);
      scope.notify([message, ...report.guidance].join("\n"), status === "failed" ? "warning" : "info");
    } catch {
      scope.notify("Terminal setup could not complete. No automatic retry is made.", "warning");
    } finally {
      this.#running = false;
    }
  }

  /** Cancels a running installation and waits for its process to end. */
  async dispose(): Promise<void> {
    this.#cancel.abort();
    await this.#process?.catch(() => undefined);
  }

  async #run(program: string, args: string[], options: Parameters<typeof runInstallCommand>[2]) {
    const { runInstallCommand } = await import("./process.ts");
    this.#process = runInstallCommand(program, args, options);
    return this.#process;
  }
}
