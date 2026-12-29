import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { notify } from "../command/hub.ts";
import type { PackageIdentity } from "../package.ts";
import { errorMessage } from "../text.ts";
import { condensedNotes } from "./changelog.ts";
import { alive, confirmChange, reloadAndSay } from "./interaction.ts";
import type { NpmPackage } from "./npm.ts";
import type { Install, Registrations } from "./registrations.ts";
import type { Source } from "./sources.ts";
import { compareVersions, npmName, pinnedVersion } from "./versions.ts";

interface UpdateOptions {
  readonly identity: PackageIdentity;
  readonly npm: NpmPackage;
  readonly registrations: Registrations;
  stop?(): Promise<void>;
}

/** A registration that was updated before the failure loads the new files already, so the message names it. */
function updateFailure(error: unknown, updated: readonly string[], latest: string): string {
  const reason = `Update failed: ${errorMessage(error, "npm error")}.`;
  if (!updated.length) return `${reason} Pi keeps loading the installed version.`;
  return `${reason} ${updated.join(", ")} already ${updated.length === 1 ? "has" : "have"} ${latest}; run the update again to finish, then /reload.`;
}

/** Updates the copies on the disk: the unpinned ones in place, a pinned or renamed one by registering the new version. */
async function install(
  outdated: readonly Install[],
  latest: string,
  { identity, registrations }: UpdateOptions,
): Promise<{ failure?: string; renamed: Source[] }> {
  const target = `npm:${identity.packageName}@${latest}`;
  const moves = ({ source }: Source): boolean => npmName(source) !== identity.packageName;
  const repins = (item: Source): boolean => moves(item) || pinnedVersion(item.source) !== undefined;
  const updated: string[] = [];
  const renamed: Source[] = [];
  const done = (item: Source): void => {
    registrations.verify(target, item.scope, latest);
    updated.push(item.source);
  };
  try {
    await registrations.refresh();
    const current = registrations.installs;
    const scopes = current.map(({ scope }) => scope);
    if (new Set(scopes).size !== scopes.length)
      throw new Error("Multiple registrations in one scope; choose one and remove the others before updating");
    for (const item of outdated) {
      const found = current.find(({ scope }) => scope === item.scope);
      if (!found || found.source !== item.source || found.version !== item.version)
        throw new Error("Package installations changed; retry the command.");
    }
    const inPlace = outdated.filter((item) => !repins(item));
    if (inPlace.length) await registrations.updateInPlace(inPlace);
    inPlace.forEach(done);
    await registrations.refresh();
    for (const item of outdated.filter(repins)) {
      await registrations.install(target, item);
      done(item);
      await registrations.refresh();
      await registrations.replace(item, target, identity.version);
      if (moves(item)) renamed.push(item);
    }
    return { renamed };
  } catch (error) {
    return { failure: updateFailure(error, updated, latest), renamed };
  }
}

async function deleteFiles(sources: readonly Source[], registrations: Registrations): Promise<string[]> {
  const left: string[] = [];
  for (const source of sources) await registrations.deleteFiles(source).catch(() => left.push(source.source));
  return left;
}

/** How the user updates a copy that does not come from npm. `pi update` keeps a clone at the tag its source names. */
function byHand({ product, version }: PackageIdentity, source: string | undefined): string {
  if (!source) return `${product} ${version} is loaded without a package registration (pi -e).`;
  if (!/^(?:git:|https?:\/\/|ssh:\/\/|git@)/.test(source))
    return `${product} ${version} is loaded from ${source}; update that copy, then run /reload.`;
  const repository = /^(.*\/[^/@]+)@[^/]+$/.exec(source)?.[1];
  const command = repository ? `pi install ${repository}@<tag> with a newer tag` : `pi update ${source}`;
  return `To update ${product}, run ${command} and then /reload.`;
}

interface Release {
  readonly latest: string;
  /** The copies it replaces. A newer one stays; with none, Pi only has to load what another one installed. */
  readonly outdated: readonly Install[];
}

/** The newest version when there is something to install or to load; otherwise the user is told why not. */
async function available(
  ctx: ExtensionCommandContext,
  { identity, npm, registrations }: UpdateOptions,
): Promise<Release | undefined> {
  const { installs, sources } = registrations;
  // Of the sources that are no npm package, only the folder this copy runs from is its own.
  const folder = sources.find(({ source }) => !npmName(source));
  if (folder || !installs.length) {
    notify(ctx, byHand(identity, folder?.source), "info");
    return undefined;
  }
  const latest = await npm.latest();
  if (!alive(ctx)) return undefined;
  if (!latest) {
    notify(
      ctx,
      `Could not read the latest ${identity.packageName} version from npm${process.env.PI_OFFLINE ? " (PI_OFFLINE)" : ""}.`,
      "warning",
    );
    return undefined;
  }
  const older = (version: string | undefined): boolean => !version || compareVersions(version, latest) < 0;
  const outdated = installs.filter(
    ({ source, version }) =>
      npmName(source) !== identity.packageName || older(version) || older(pinnedVersion(source) ?? latest),
  );
  if (!outdated.length && !older(identity.version)) {
    notify(ctx, `${identity.product} ${identity.version} is up to date.`, "info");
    return undefined;
  }
  return { latest, outdated };
}

/** Updates in place through Pi's package manager and reloads. Settings and state stay where they are. */
export async function updatePackage(ctx: ExtensionCommandContext, options: UpdateOptions): Promise<void> {
  const { identity, npm, registrations, stop } = options;
  const release = await available(ctx, options);
  if (!release) return;
  const { latest, outdated } = release;
  const beside = outdated.flatMap(({ version }) => version ?? []).toSorted(compareVersions)[0];
  const from = compareVersions(identity.version, latest) < 0 ? identity.version : (beside ?? identity.version);
  const notes = await npm.notes(latest, from);
  if (!alive(ctx)) return;
  const copies = (outdated.length ? outdated : registrations.installs).map(
    ({ source, scope }) => `${source}${scope === "project" ? " (project)" : ""}`,
  );
  const approved = await confirmChange(
    ctx,
    `Update ${identity.product} ${from} → ${latest}?`,
    [
      `Source: ${copies.join(", ")}`,
      identity.bundleEntry
        ? "npm replaces all bundled plugins. Settings and state are kept; Pi reloads afterwards."
        : "npm replaces only this package. Settings and state are kept; Pi reloads afterwards and shows what's new at its next start.",
      ...(notes ? [`What's new since ${from}:`] : []),
    ].join("\n\n"),
    notes ? { notes: condensedNotes(notes) } : undefined,
  );
  if (!approved) return;
  const { failure, renamed } = await install(outdated, latest, options);
  if (failure) {
    notify(ctx, failure, "error");
    return;
  }
  const left = await deleteFiles(renamed, registrations);
  const note = left.length ? ` The files of ${left.join(", ")} could not be deleted; Pi no longer loads them.` : "";
  await ctx.waitForIdle();
  // What does not stop is started anew by the reloaded code.
  await stop?.().catch(() => undefined);
  await reloadAndSay(ctx, `${identity.product} ${latest} is installed.${note}`, "Run /reload to load it.");
}
