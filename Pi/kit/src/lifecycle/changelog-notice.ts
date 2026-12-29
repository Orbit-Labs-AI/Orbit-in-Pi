import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { HOST_JSON_BYTES, readJsonRecord } from "../json.ts";
import { lazy, loadRest } from "../lazy.ts";
import type { PackageIdentity } from "../package.ts";
import { processState } from "../process-state.ts";
import { changelogRecords, recordsOf } from "./sources.ts";

/** Shown in the transcript only; it never reaches the model. */
export const CHANGELOG_ENTRY = "orbit.lifecycle.changelog.v1";

const renderer = lazy(() => import("./changelog-renderer.ts"), "tui");
const missedModule = lazy(() => import("./missed-notes.ts"), "tui");

// Each packed plugin has a copy of the kit, and those of Orbit in Pi share a changelog. Pi hands them all the same event.
const claims = processState(
  "orbit.lifecycle.changelog.claims.v1",
  () => new WeakMap<object, Set<string>>(),
  (known): known is WeakMap<object, Set<string>> => known instanceof WeakMap,
);

/** Whether this is the first handler of an event that asks for a job. */
function claim(event: object, job: string): boolean {
  const taken = claims.get(event) ?? new Set<string>();
  claims.set(event, taken);
  if (taken.has(job)) return false;
  taken.add(job);
  return true;
}

/** Shows the notes Pi leaves out after an update, when Pi would show them: once, in a new session. */
export function registerChangelogNotice(
  pi: Pick<ExtensionAPI, "on" | "appendEntry" | "registerEntryRenderer">,
  agentDir: string,
  installation: PackageIdentity,
): void {
  // Read while the extension loads: Pi records the version it runs before the session starts.
  const settings = readJsonRecord(join(agentDir, "settings.json"), HOST_JSON_BYTES);
  const recorded = recordsOf(installation, changelogRecords(settings));
  const changed = recorded.some(({ version }) => version !== installation.version);
  pi.on("session_start", async (event, ctx) => {
    void loadRest(1000, ctx.mode);
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    if (claim(event, CHANGELOG_ENTRY)) pi.registerEntryRenderer(CHANGELOG_ENTRY, (await renderer()).draw);
    if (!changed || event.reason !== "startup" || !claim(event, installation.root)) return;
    if (ctx.sessionManager.getEntries().some(({ type }) => type === "message")) return;
    const { missedNotes } = await missedModule();
    const notes = await missedNotes(ctx, agentDir, installation, recorded, (version) =>
      claim(event, `${CHANGELOG_ENTRY}.shared.${version}`),
    );
    if (notes) pi.appendEntry(CHANGELOG_ENTRY, { packageName: installation.packageName, ...notes });
  });
}
