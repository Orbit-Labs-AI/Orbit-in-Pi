import { join } from "node:path";
import { InteractiveMode, SettingsManager } from "@earendil-works/pi-coding-agent";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { pluginEntry } from "../../src/entry.ts";
import { CHANGELOG_ENTRY } from "../../src/lifecycle/changelog-notice.ts";
import { sample } from "./sample.mjs";

export const NAME = "@orbit-labs-ai/pi-sample";

/** A changelog with these releases, newest first, and with those from before a version reset below. */
export const changelog = (versions, archived = []) =>
  [
    "# Changelog",
    ...versions.map((version) => `## ${version} — 2026-12-28\n\n- News of ${version}.`),
    ...(archived.length ? ["## Before the shared version number"] : []),
    ...archived.map((version) => `### ${version} — 2026-12-20\n\n- News of ${version}.`),
  ].join("\n\n");

/**
 * An agent folder whose Pi starts again and again. `start` says which releases the user sees notes of: those Pi's own
 * code shows for what it finds in its settings, and those the package adds.
 */
export function starts(t, { packageName = NAME, releases, archived, records = {} }) {
  const agentDir = tempDir(t);
  const project = join(agentDir, "project");
  setEnv(t, { PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" });
  writeFiles(agentDir, { "settings.json": { extensionChangelogVersions: records } });
  const base = { user: agentDir, project: join(project, ".pi") };
  const packages = { user: [], project: [] };
  const folder = (scope) => join(base[scope], "npm/node_modules", packageName);
  const key = (source, scope) => JSON.stringify({ source, scope });

  return {
    agentDir,
    key,
    get records() {
      return readJson(join(agentDir, "settings.json")).extensionChangelogVersions;
    },
    /** What an update leaves behind, whoever made it: a registration, and the release npm put on the disk. */
    install(source, version, scope = "user") {
      packages[scope] = [source];
      const file = join(base[scope], "settings.json");
      const settings = scope === "user" ? readJson(file) : {};
      writeFiles(base[scope], { "settings.json": { ...settings, packages: packages[scope] } });
      writeFiles(folder(scope), {
        "package.json": { name: packageName, version, pi: { extensions: ["./index.ts"] } },
        "CHANGELOG.md": changelog(releases.slice(releases.indexOf(version)), archived),
      });
    },
    async start({ identities, copies = 1, messages = [], mode = "tui" } = {}) {
      const scope = packages.project.length ? "project" : "user";
      const root = folder(scope);
      const { version } = readJson(join(root, "package.json"));
      const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
      const loaded = identities?.(root) ?? Array.from({ length: copies }, () => sample(root, { packageName, version }));
      const hosts = loaded.map((identity) => {
        const host = recordingPi();
        pluginEntry(identity, () => {})(host.pi);
        return host;
      });
      const seen = [];
      const { ctx } = recordingContext(project, { mode, branch: messages, isProjectTrusted: () => true });
      if (mode === "tui") {
        const [source] = packages[scope];
        const sourceInfo = {
          source,
          scope,
          origin: "package",
          baseDir: root,
          changelogPath: join(root, "CHANGELOG.md"),
        };
        const pi = Object.assign(Object.create(InteractiveMode.prototype), {
          runtimeHost: {
            session: {
              state: { messages },
              settingsManager,
              resourceLoader: { getExtensions: () => ({ extensions: [{ sourceInfo }] }) },
            },
          },
        });
        seen.push(...pi.getExtensionChangelogUpdates().map(({ markdown }) => markdown));
        await settingsManager.flush();
      }
      const event = { type: "session_start", reason: "startup" };
      for (const host of hosts) await host.emit("session_start", event, ctx);
      const added = hosts.flatMap(({ entries }) => entries);
      for (const { customType, data } of added) if (customType === CHANGELOG_ENTRY) seen.push(data.markdown);
      return seen.flatMap((markdown) => [...markdown.matchAll(/^## \S+ (\d+\.\d+\.\d+)/gm)].map(([, found]) => found));
    },
  };
}
