import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isRecord, readJsonRecord, HOST_JSON_BYTES } from "../json.ts";
import { lazy, loadRest } from "../lazy.ts";
import type { PackageIdentity } from "../package.ts";
import { processState } from "../process-state.ts";
import { changelogBetween } from "./changelog.ts";
import { changelogKey, changelogRecords } from "./sources.ts";
import { compareVersions, npmName } from "./versions.ts";

/** Shown in the transcript only; it never reaches the model. */
export const CHANGELOG_ENTRY = "orbit.lifecycle.changelog.v1";

interface MissedNotes {
  readonly from: string;
  readonly to: string;
  readonly markdown: string;
}

function userSources(settings: unknown): string[] {
  const packages = isRecord(settings) && Array.isArray(settings.packages) ? settings.packages : [];
  return packages
    .map((entry) => (isRecord(entry) ? entry.source : entry))
    .filter((source) => typeof source === "string");
}

function recordedVersion(key: string, value: unknown, owns: (source: string) => boolean): string | undefined {
  try {
    const { source, scope } = JSON.parse(key) as { source?: unknown; scope?: unknown };
    if (scope !== "user" || typeof source !== "string" || !owns(source)) return undefined;
    return typeof value === "string" ? /^v?(\d+\.\d+\.\d+)/.exec(value)?.[1] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pi shows the notes since the version it recorded under a registration's source. A pinned source changes with every
 * `pi install npm:<name>@<version>`, and Pi takes the new one for a first install and shows nothing: these are the
 * notes it skips. Undefined when Pi shows them itself, and on a real first install.
 */
function missedNotes(agentDir: string, identity: PackageIdentity): MissedNotes | undefined {
  const settings = readJsonRecord(join(agentDir, "settings.json"), HOST_JSON_BYTES);
  const names = new Set([identity.packageName, ...identity.legacyPackageNames]);
  const owns = (source: string): boolean => names.has(npmName(source) ?? "");
  const [source, ...others] = userSources(settings).filter(owns);
  const records = changelogRecords(settings);
  if (!source || others.length || records[changelogKey({ source, scope: "user" })] !== undefined) return undefined;
  const from = Object.entries(records)
    .flatMap(([key, value]) => recordedVersion(key, value, owns) ?? [])
    .sort(compareVersions)
    .at(-1);
  if (!from || compareVersions(identity.version, from) <= 0) return undefined;
  let text: string;
  try {
    text = readFileSync(join(identity.root, "CHANGELOG.md"), "utf8");
  } catch {
    return undefined;
  }
  const markdown = changelogBetween(text, from, identity.version, identity.packageName);
  return markdown ? { from, to: identity.version, markdown } : undefined;
}

const renderer = lazy(() => import("./changelog-renderer.ts"), "tui");
// Each packed plugin has a copy of the kit. Pi shares one event across its handlers, but builds a new registry on reload.
const rendered = processState(
  "orbit.lifecycle.changelog.renderers.v1",
  () => new WeakSet<object>(),
  (known): known is WeakSet<object> => known instanceof WeakSet,
);

/** Runs when the extension loads, before Pi compares its records; shows the notes once, in a new session, as Pi does. */
export function registerChangelogNotice(
  pi: Pick<ExtensionAPI, "on" | "appendEntry" | "registerEntryRenderer">,
  agentDir: string,
  identity: PackageIdentity,
): void {
  let notes = identity.bundleEntry ? undefined : missedNotes(agentDir, identity);
  pi.on("session_start", async (event, ctx) => {
    void loadRest(1000, ctx.mode);
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    if (!rendered.has(event)) {
      pi.registerEntryRenderer(CHANGELOG_ENTRY, (await renderer()).draw);
      rendered.add(event);
    }
    if (!notes || event.reason !== "startup") return;
    const shown = notes;
    notes = undefined;
    const resumed = ctx.sessionManager.getEntries().some((entry) => entry.type === "message");
    if (!resumed) pi.appendEntry(CHANGELOG_ENTRY, { packageName: identity.packageName, ...shown });
  });
}
