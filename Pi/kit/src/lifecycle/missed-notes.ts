import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { PackageIdentity } from "../package.ts";
import { changelogBetween, releaseOrder } from "./changelog.ts";
import { Registrations } from "./registrations.ts";
import { changelogKey, type ChangelogRecord } from "./sources.ts";
import { compareVersions } from "./versions.ts";

interface MissedNotes {
  readonly from: string;
  readonly to: string;
  readonly markdown: string;
}

/**
 * Pi records what it showed under the exact source of a registration: a new pin is a first installation to it and shows
 * nothing. And it compares numbers, which started again lower once. These are the notes it leaves out.
 */
export async function missedNotes(
  ctx: ExtensionContext,
  agentDir: string,
  installation: PackageIdentity,
  recorded: readonly ChangelogRecord[],
  firstShared: (version: string) => boolean,
): Promise<MissedNotes | undefined> {
  const { packageName, version: to } = installation;
  const registrations = new Registrations(ctx, agentDir, installation);
  const running = registrations.currentInstall;
  if (!running) return undefined;
  const key = changelogKey(running);
  let text: string;
  try {
    text = readFileSync(join(installation.root, "CHANGELOG.md"), "utf8");
  } catch {
    return undefined; // npm is replacing the package: the next start has its notes.
  }
  const compare = releaseOrder(text);
  const from =
    recorded
      .map(({ version }) => version)
      .toSorted(compare)
      .at(-1) ?? to;
  const shown = recorded.find((record) => record.key === key)?.version;
  const short = registrations.settings.getCollapseChangelog();
  const markdown = changelogBetween(text, from, to, packageName, (version, notes) => {
    if (shown !== undefined && compareVersions(version, shown) > 0) return undefined;
    if (short || installation.bundleEntry) return notes;
    return notes
      .split(/^(?=### )/m)
      .filter((section) => !/^### Shared by the Orbit plugins\r?$/m.test(section) || firstShared(version))
      .join("")
      .trimEnd();
  });
  // One version for every source: whichever the user changes to next, Pi then shows only what is new.
  await registrations.recordChangelog(
    [...recorded.map((record) => record.key), key],
    compare(from, to) > 0 ? from : to,
  );
  if (!markdown) return undefined;
  return { from, to, markdown: short ? `Updated ${packageName} to v${to}.` : markdown };
}
