import { join } from "node:path";
import {
  DefaultPackageManager,
  getAgentDir,
  ProjectTrustStore,
  SettingsManager,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { registerChangelogNotice } from "./lifecycle/changelog-notice.ts";
import { loadedCopies, onlySources, registeredSources, standaloneSources } from "./lifecycle/sources.ts";
import { installationOf, type PackageIdentity } from "./package.ts";
import { processState } from "./process-state.ts";
import { quitsInTime } from "./quit.ts";
import { plainLine } from "./text.ts";

/** The registration that loads this plugin on its own. Without a candidate the bundled copy registers at once. */
function standalone(plugin: PackageIdentity, agentDir: string): Promise<string | undefined> | undefined {
  // Pi's runtime getters aren't bound while factories register commands, flags and tools.
  const cwd = process.cwd();
  const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const trusted = new ProjectTrustStore(agentDir).get(cwd) ?? settings.getDefaultProjectTrust() === "always";
  if (trusted) settings.setProjectTrusted(true);
  const managerOf = (settingsManager: SettingsManager): DefaultPackageManager =>
    new DefaultPackageManager({ cwd, agentDir, settingsManager, commandOutput: "capture" });
  const candidates = standaloneSources(registeredSources(settings, managerOf(settings)), plugin);
  if (!candidates.length) return;
  return loadedCopies(managerOf(onlySources(settings, candidates)), plugin).then(([copy]) => copy?.source);
}

export function pluginEntry(plugin: PackageIdentity, register: ExtensionFactory): ExtensionFactory {
  const owner = installationOf(plugin);
  return (pi) => {
    const agentDir = getAgentDir();
    registerChangelogNotice(pi, agentDir, owner);
    const candidate = owner.bundleEntry ? standalone(plugin, agentDir) : undefined;
    if (!candidate) return register(quitsInTime(pi));
    return candidate.then((source) => {
      if (!source) return register(quitsInTime(pi));
      pi.on("session_start", (_, ctx) => {
        if (!ctx.hasUI) return;
        const warned = processState(
          "orbit.bundle.duplicates",
          () => new Set<string>(),
          (value): value is Set<string> => value instanceof Set,
        );
        const key = join(agentDir, plugin.packageName);
        if (warned.has(key)) return;
        warned.add(key);
        ctx.ui.notify(
          plainLine(
            `${plugin.product} is installed twice. Using the standalone copy. Remove ${source} to use the copy in ${owner.product}, or disable ${owner.bundleEntry} in pi config.`,
          ),
          "warning",
        );
      });
    });
  };
}
