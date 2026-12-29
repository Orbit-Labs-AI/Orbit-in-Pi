import { shellQuote } from "../kit/programs.ts";
import { runInstallCommand } from "./process.ts";
import { inspectTerminalSetup, type TerminalSetup } from "./setup.ts";

type Recipe = NonNullable<TerminalSetup["install"]>;
interface TerminalInstallOptions {
  confirm: (recipe: Recipe) => Promise<boolean>;
  progress?: (recipe: Recipe) => void;
  signal?: AbortSignal;
  inspect?: () => Promise<TerminalSetup>;
  run?: typeof runInstallCommand;
}
interface TerminalInstallResult {
  status: "installed" | "skipped" | "cancelled" | "failed";
  message: string;
  report: TerminalSetup;
}

const CANCELLED = "Ghostty installation cancelled; no further installation command will run.";

/** Run the approved recipe, then confirm that Ghostty is now found. A new report is returned once it was taken. */
async function runApproved(
  approved: Recipe,
  options: TerminalInstallOptions,
  inspect: () => Promise<TerminalSetup>,
): Promise<{ status: TerminalInstallResult["status"]; message: string; report?: TerminalSetup }> {
  try {
    const completed = await (options.run ?? runInstallCommand)(approved.command, approved.args, {
      signal: options.signal,
    });
    if (options.signal?.aborted) return { status: "cancelled", message: CANCELLED };
    if (completed.killed || completed.code !== 0) {
      return {
        status: "failed",
        message:
          "Ghostty installation failed or timed out. Homebrew may have made partial changes; check it in your shell before retrying. Rich Content remains usable with text math.",
      };
    }
    const report = await inspect();
    if (!report.terminals.some((terminal) => terminal.name === "Ghostty")) {
      return {
        status: "failed",
        report,
        message:
          "Homebrew finished, but Ghostty was not found in the checked locations. Verify the installation manually; graphics have not been enabled in this terminal.",
      };
    }
    return {
      status: "installed",
      report,
      message:
        "Ghostty is installed. Open it yourself, return to the same folder, and run pi --continue. This terminal and Pi settings were not changed.",
    };
  } catch {
    return {
      status: "failed",
      message:
        "The Ghostty installation command could not complete. Check Homebrew in your shell; no automatic retry or rollback is attempted.",
    };
  }
}

/** Run only by `/rich setup install`; never called on extension load. */
export async function offerTerminalInstallation(options: TerminalInstallOptions): Promise<TerminalInstallResult> {
  const inspect = options.inspect ?? inspectTerminalSetup;
  let report = await inspect();
  const result = (status: TerminalInstallResult["status"], message: string): TerminalInstallResult => ({
    status,
    message,
    report,
  });
  const cancelled = () => result("cancelled", CANCELLED);
  if (options.signal?.aborted) return cancelled();
  if (!report.install) return result("skipped", report.reason);
  const approved = report.install;
  if (!(await options.confirm({ command: approved.command, args: [...approved.args] })) || options.signal?.aborted)
    return cancelled();
  // Another installer may have finished while the user considered the dialog.
  report = await inspect();
  if (options.signal?.aborted) return cancelled();
  if (!report.install) return result("skipped", report.reason);
  if (JSON.stringify(report.install) !== JSON.stringify(approved)) {
    return result("cancelled", "The installation plan changed after confirmation. Run setup again to review it.");
  }
  options.progress?.(approved);
  const outcome = await runApproved(approved, options, inspect);
  if (outcome.report) report = outcome.report;
  return result(outcome.status, outcome.message);
}

/** Display a POSIX command without interpreting paths or allowing terminal-control injection. */
export function installationCommand(recipe: Recipe): string {
  return [recipe.command, ...recipe.args]
    .map((value) => shellQuote(value.replace(/[\x00-\x1f\x7f-\x9f]/gu, "?")))
    .join(" ");
}
