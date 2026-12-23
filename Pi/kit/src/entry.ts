import { join } from "node:path";
import {
  DefaultPackageManager,
  getAgentDir,
  ProjectTrustStore,
  SettingsManager,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { readJsonRecord } from "./json.ts";
import { npmName } from "./lifecycle/versions.ts";
import { installationOf, type PackageIdentity } from "./package.ts";
import { processState } from "./process-state.ts";
import { plainLine } from "./text.ts";

function standalone(plugin: PackageIdentity, agentDir: string): Promise<string | undefined> | undefined {
  // Pi's runtime getters aren't bound while factories register commands, flags and tools.
  const cwd = process.cwd();
  const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const trusted = new ProjectTrustStore(agentDir).get(cwd) ?? settings.getDefaultProjectTrust() === "always";
  if (trusted) settings.setProjectTrusted(true);
  const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager: settings, commandOutput: "capture" });
  const names = new Set([plugin.packageName, ...plugin.legacyPackageNames]);
  const candidates = manager.listConfiguredPackages().filter(({ source, installedPath }) => {
    const name = npmName(source) ?? (installedPath && readJsonRecord(join(installedPath, "package.json")).name);
    return typeof name === "string" && names.has(name);
  });
  if (!candidates.length) return;
  // Let Pi resolve filtering and project overrides. A missing package must not install itself here.
  return manager
    .resolve(async () => "skip")
    .then(
      ({ extensions }) =>
        candidates.find(({ source, scope }) =>
          extensions.some(({ enabled, metadata }) => enabled && metadata.source === source && metadata.scope === scope),
        )?.source,
    );
}

export function pluginEntry(plugin: PackageIdentity, register: ExtensionFactory): ExtensionFactory {
  const owner = installationOf(plugin);
  if (!owner.bundleEntry) return register;
  return (pi) => {
    const agentDir = getAgentDir();
    const candidate = standalone(plugin, agentDir);
    if (!candidate) return register(pi);
    return candidate.then((source) => {
      if (!source) return register(pi);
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
