import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { countFiles, sessionFolders } from "../artifacts/store.ts";
import { abandonedFolders } from "../files/temporary.ts";
import { IDENTITY } from "../identity.ts";
import { confirmChange } from "../kit/lifecycle/interaction.ts";
import type { PackageLifecycle } from "../kit/lifecycle/lifecycle.ts";
import type { UninstallPlan } from "../kit/lifecycle/uninstall.ts";
import { dataDirectory } from "../kit/package.ts";
import { exec } from "../pane/exec.ts";
import type { Settings } from "../settings.ts";
import { installedGhostty, removeGhostty } from "../setup/ghostty.ts";
import type { runInstallCommand } from "../setup/process.ts";
import { removeRule } from "../setup/rex.ts";

const HOUR_MS = 60 * 60 * 1000;

function entriesBut(folder: string, kept: string): string[] {
  return readdirSync(folder)
    .filter((name) => name !== kept)
    .map((name) => join(folder, name));
}

/** Every file the plugin created. What the user may still need, artifacts and Ghostty, goes only when they say so. */
export async function uninstallPlan(
  ctx: ExtensionCommandContext,
  { agentDir, log }: Pick<PackageLifecycle, "agentDir" | "log">,
  settings: Pick<Settings, "freeze">,
  options: { temp?: string; run?: typeof runInstallCommand } = {},
): Promise<UninstallPlan> {
  const data = dataDirectory(agentDir, IDENTITY);
  const folder = sessionFolders(agentDir);
  const files = countFiles(folder);
  const keep =
    files > 0 &&
    !(await confirmChange(
      ctx,
      files === 1 ? "Also delete your artifact?" : `Also delete your ${files} artifacts?`,
      `The files in ${folder} also open without Pi. Keep them if you still need them.`,
    ));
  const ghostty = installedGhostty(log);
  const removes =
    ghostty !== undefined &&
    (await confirmChange(
      ctx,
      "Also uninstall Ghostty?",
      `${IDENTITY.product} installed it with Homebrew on ${ghostty.installedAt.slice(0, 10)}. Keep it if you use it.`,
    ));
  const rule = removeRule(log, exec);
  return {
    paths: [...(keep ? entriesBut(data, basename(folder)) : [data]), ...abandonedFolders(options.temp, HOUR_MS)],
    notes: keep ? [`Artifacts stay in ${folder}.`] : [],
    steps: [...(rule ? [rule] : []), ...(removes ? [removeGhostty(ghostty, options.run)] : [])],
    freeze: () => settings.freeze(),
  };
}
