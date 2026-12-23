import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities } from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import { command, IDENTITY } from "../identity.ts";
import type { VersionLog } from "../kit/lifecycle/record.ts";
import { recordGhostty } from "./ghostty.ts";
import type { runInstallCommand } from "./process.ts";

/** `/rich setup` reports the terminal and what it can draw; `/rich setup install` offers Ghostty through Homebrew. */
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
      ].join("\n"),
    );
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
          const approved = await ctx.ui.confirm(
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
