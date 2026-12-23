import { isRecord } from "../kit/json.ts";
import type { VersionLog } from "../kit/lifecycle/record.ts";
import type { UninstallStep } from "../kit/lifecycle/uninstall.ts";
import { runInstallCommand } from "./process.ts";

const BREW_MS = 10 * 60_000;

/** The Ghostty that `/rich setup install` installed: the uninstall offers to remove that one only. */
interface InstalledGhostty {
  readonly brew: string;
  readonly installedAt: string;
}

export function recordGhostty(log: VersionLog, brew: string, now = new Date()): void {
  const record = log.read();
  if (record) log.update({ extra: { ...record.extra, ghostty: { brew, installedAt: now.toISOString() } } });
}

export function installedGhostty(log: VersionLog): InstalledGhostty | undefined {
  const { ghostty } = log.read()?.extra ?? {};
  if (!isRecord(ghostty)) return undefined;
  const { brew, installedAt } = ghostty;
  return typeof brew === "string" && brew.startsWith("/") && typeof installedAt === "string"
    ? { brew, installedAt }
    : undefined;
}

export function removeGhostty({ brew }: InstalledGhostty, run = runInstallCommand): UninstallStep {
  return {
    label: "Uninstall Ghostty with Homebrew",
    run: async () => {
      const { code, killed } = await run(brew, ["uninstall", "--cask", "ghostty"], { timeout: BREW_MS });
      if (code !== 0 || killed) throw new Error("Homebrew could not remove it; run brew uninstall --cask ghostty");
    },
  };
}
