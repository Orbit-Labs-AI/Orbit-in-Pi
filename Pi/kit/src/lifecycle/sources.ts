import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { isRecord } from "../json.ts";
import type { PackageIdentity } from "../package.ts";
import { npmName } from "./versions.ts";

export interface Source {
  readonly source: string;
  readonly scope: "user" | "project";
  readonly installedPath?: string;
}

function canonical(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

/** The registrations that load a package: under its npm names, earlier ones included, or from its own folder. */
export function ownSources(sources: readonly Source[], identity: PackageIdentity): Source[] {
  const names = new Set([identity.packageName, ...identity.legacyPackageNames]);
  const root = canonical(identity.root);
  return sources.filter(({ source, installedPath }) => {
    const name = npmName(source);
    return name ? names.has(name) : installedPath !== undefined && canonical(installedPath) === root;
  });
}

/** Registrations under an earlier name, which Pi loads as a second copy. */
export function legacySources(sources: readonly Source[], identity: PackageIdentity): Source[] {
  return sources.filter(({ source }) => identity.legacyPackageNames.includes(npmName(source) ?? ""));
}

/** The key Pi keeps the last changelog version it showed under. */
export function changelogKey({ source, scope }: Pick<Source, "source" | "scope">): string {
  return JSON.stringify({ source, scope });
}

export function changelogRecords(settings: unknown): Readonly<Record<string, unknown>> {
  const records = isRecord(settings) ? settings.extensionChangelogVersions : undefined;
  return isRecord(records) ? records : {};
}
