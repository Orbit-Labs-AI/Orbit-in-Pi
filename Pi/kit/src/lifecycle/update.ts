import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { notify } from "../command/hub.ts";
import type { PackageIdentity } from "../package.ts";
import { errorMessage, plainText } from "../text.ts";
import { condensedNotes } from "./changelog.ts";
import type { NpmPackage } from "./npm.ts";
import type { Registrations } from "./registrations.ts";
import type { Source } from "./sources.ts";
import { compareVersions, npmName, pinnedVersion } from "./versions.ts";

interface UpdateOptions {
  readonly identity: PackageIdentity;
  readonly npm: NpmPackage;
  readonly registrations: Registrations;
  stop?(): Promise<void>;
}

/** False once Pi replaced the session a command ran in: npm answers after seconds, and the context throws by then. */
function alive(ctx: ExtensionCommandContext): boolean {
  try {
    return Boolean(ctx.ui);
  } catch {
    return false;
  }
}

/** A registration that was updated before the failure loads the new files already, so the message names it. */
function updateFailure(error: unknown, updated: readonly string[], latest: string): string {
  const reason = `Update failed: ${errorMessage(error, "npm error")}.`;
  if (!updated.length) return `${reason} Pi keeps loading the installed version.`;
  return `${reason} ${updated.join(", ")} already ${updated.length === 1 ? "has" : "have"} ${latest}; run the update again to finish, then /reload.`;
}

/** Updates every npm registration: an unpinned one in place, a pinned or renamed one by registering the new version. */
async function install(
  npmSources: readonly Source[],
  latest: string,
  { identity, registrations }: UpdateOptions,
): Promise<{ failure?: string; renamed: Source[] }> {
  const target = `npm:${identity.packageName}@${latest}`;
  const updated: string[] = [];
  const renamed: Source[] = [];
  try {
    if (new Set(npmSources.map(({ scope }) => scope)).size !== npmSources.length)
      throw new Error("Multiple registrations in one scope; choose one and remove the others before updating");
    for (const item of npmSources) {
      const moves = npmName(item.source) !== identity.packageName;
      const repin = moves || pinnedVersion(item.source) !== undefined;
      await registrations.refresh();
      await (repin ? registrations.install(target, item) : registrations.updateInPlace(item));
      registrations.verify(target, item.scope, latest);
      updated.push(item.source);
      await registrations.refresh();
      if (repin) await registrations.replace(item, target, identity.version);
      if (moves) renamed.push(item);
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

/** The newest version when there is something to install; otherwise the user is told why not. */
async function available(
  ctx: ExtensionCommandContext,
  npmSources: readonly Source[],
  { identity, npm, registrations }: UpdateOptions,
): Promise<string | undefined> {
  if (!npmSources.length) {
    const git = registrations.sources.find(({ source }) => /^(?:git:|https?:\/\/|ssh:\/\/|git@)/.test(source));
    if (git && identity.bundleEntry) {
      notify(ctx, `To update ${identity.product}, run pi update ${git.source} and then /reload.`, "info");
      return undefined;
    }
    const from = registrations.sources.map(({ source }) => source).join(", ");
    const how = from ? `from ${from}; update that copy, then run /reload` : "without a package registration (pi -e)";
    notify(ctx, `${identity.product} ${identity.version} is loaded ${how}.`, "info");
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
  const current = npmSources.every(({ source }) => npmName(source) === identity.packageName);
  if (current && compareVersions(latest, identity.version) <= 0) {
    notify(ctx, `${identity.product} ${identity.version} is up to date.`, "info");
    return undefined;
  }
  return latest;
}

/** Updates in place through Pi's package manager and reloads. Settings and state stay where they are. */
export async function updatePackage(ctx: ExtensionCommandContext, options: UpdateOptions): Promise<void> {
  const { identity, npm, registrations, stop } = options;
  const npmSources = registrations.sources.filter(({ source }) => npmName(source));
  const latest = await available(ctx, npmSources, options);
  if (!latest) return;
  const notes = await npm.notes(latest);
  if (!alive(ctx)) return;
  const approved = await ctx.ui.confirm(
    `Update ${identity.product} ${identity.version} → ${latest}?`,
    plainText(
      [
        `Source: ${npmSources.map(({ source }) => source).join(", ")}`,
        identity.bundleEntry
          ? "npm replaces all bundled plugins. Settings and state are kept; Pi reloads afterwards."
          : "npm replaces only this package. Settings and state are kept; Pi reloads afterwards, and shows these notes at its next start.",
        ...(notes ? [`What's new since ${identity.version}:\n${condensedNotes(notes)}`] : []),
      ].join("\n\n"),
    ),
  );
  if (!approved) return;
  const { failure, renamed } = await install(npmSources, latest, options);
  if (failure) {
    notify(ctx, failure, "error");
    return;
  }
  const left = await deleteFiles(renamed, registrations);
  const note = left.length ? ` The files of ${left.join(", ")} could not be deleted; Pi no longer loads them.` : "";
  notify(ctx, `${identity.product} ${latest} installed. Reloading…${note}`, "info");
  await ctx.waitForIdle();
  // What does not stop is started anew by the reloaded code.
  await stop?.().catch(() => undefined);
  await ctx.reload();
}
