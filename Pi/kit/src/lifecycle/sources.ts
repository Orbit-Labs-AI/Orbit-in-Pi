import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SettingsManager, type DefaultPackageManager } from "@earendil-works/pi-coding-agent";
import { isRecord, readJsonRecord } from "../json.ts";
import type { PackageIdentity } from "../package.ts";
import { npmName } from "./versions.ts";

export interface Source {
  readonly source: string;
  readonly scope: "user" | "project";
  /** Of a folder or a clone; an npm package is known by its name. */
  readonly installedPath?: string;
}

type Registration = ReturnType<SettingsManager["getPackages"]>[number];

export const sourceOf = (registration: Registration): string =>
  typeof registration === "string" ? registration : registration.source;

/** Every package in Pi's settings. Pi's own list also runs npm for each package whose files it does not find. */
export function registeredSources(settings: SettingsManager, manager: DefaultPackageManager): Source[] {
  const listed = (scope: Source["scope"], packages: readonly Registration[] = []): Source[] =>
    packages.map((registration) => {
      const source = sourceOf(registration);
      const installedPath = npmName(source) ? undefined : manager.getInstalledPath(source, scope);
      return { source, scope, ...(installedPath ? { installedPath } : {}) };
    });
  return [
    ...listed("user", settings.getGlobalSettings().packages),
    ...listed("project", settings.getProjectSettings().packages),
  ];
}

const namesOf = ({ packageName, legacyPackageNames }: PackageIdentity): ReadonlySet<unknown> =>
  new Set([packageName, ...legacyPackageNames]);

function canonical(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

/** The registrations that load a package: under its npm names, earlier ones included, or from its own folder. */
export function ownSources(sources: readonly Source[], identity: PackageIdentity): Source[] {
  const names = namesOf(identity);
  const root = canonical(identity.root);
  return sources.filter(({ source, installedPath }) => {
    const name = npmName(source);
    return name ? names.has(name) : installedPath !== undefined && canonical(installedPath) === root;
  });
}

/** A checkout or temporary copy must not claim an npm installation just because it has the same name. */
export function runsFromNpm(
  candidates: readonly Source[],
  identity: PackageIdentity,
  manager: Pick<DefaultPackageManager, "getInstalledPath">,
): boolean {
  if (candidates.some(({ installedPath }) => installedPath)) return false;
  const root = canonical(identity.root);
  const installed = candidates.flatMap(({ source, scope }) => manager.getInstalledPath(source, scope) ?? []);
  return !installed.length || installed.some((path) => canonical(path) === root);
}

/** The package a file belongs to. A plugin in Orbit in Pi keeps a package.json of its own. */
function packageAt(path: string): unknown {
  for (let folder = path; dirname(folder) !== folder; folder = dirname(folder)) {
    const { name } = readJsonRecord(join(folder, "package.json"));
    if (name !== undefined) return name;
  }
  return undefined;
}

/** The registrations of a plugin on its own: under its npm names, or as a folder or file that holds it. */
export function standaloneSources(sources: readonly Source[], plugin: PackageIdentity): Source[] {
  const names = namesOf(plugin);
  return sources.filter(({ source, installedPath }) =>
    names.has(npmName(source) ?? (installedPath && packageAt(installedPath))),
  );
}

/** The settings with these registrations alone, filters included, so that Pi has no missing package to look for. */
export function onlySources(settings: SettingsManager, sources: readonly Source[]): SettingsManager {
  const keys = new Set(sources.map(changelogKey));
  const kept = (scope: Source["scope"], packages: readonly Registration[] = []): Registration[] =>
    packages.filter((registration) => keys.has(changelogKey({ source: sourceOf(registration), scope })));
  const contents = {
    global: { npmCommand: settings.getNpmCommand(), packages: kept("user", settings.getGlobalSettings().packages) },
    project: { packages: kept("project", settings.getProjectSettings().packages) },
  };
  return SettingsManager.fromStorage(
    { withLock: (scope, read) => void read(JSON.stringify(contents[scope])) },
    { projectTrusted: settings.isProjectTrusted() },
  );
}

/** Where Pi loads a plugin from, alone or in Orbit in Pi, with its filters applied. Nothing missing is installed. */
export async function loadedCopies(manager: DefaultPackageManager, plugin: PackageIdentity): Promise<Source[]> {
  const names = namesOf(plugin);
  const { extensions } = await manager.resolve(async () => "skip");
  return extensions.flatMap(({ path, enabled, metadata: { origin, source, scope } }) =>
    enabled && origin === "package" && scope !== "temporary" && names.has(packageAt(path)) ? [{ source, scope }] : [],
  );
}

/** The key Pi keeps the last changelog version it showed under. */
export function changelogKey({ source, scope }: Pick<Source, "source" | "scope">): string {
  return JSON.stringify({ source, scope });
}

export function changelogRecords(settings: unknown): Readonly<Record<string, unknown>> {
  const records = isRecord(settings) ? settings.extensionChangelogVersions : undefined;
  return isRecord(records) ? records : {};
}

export interface ChangelogRecord {
  readonly key: string;
  readonly version: string;
}

function sourceIn(key: string): unknown {
  try {
    const parsed: unknown = JSON.parse(key);
    return isRecord(parsed) ? parsed.source : undefined;
  } catch {
    return undefined;
  }
}

/** What Pi recorded for a package under every npm source it ever had. */
export function recordsOf(identity: PackageIdentity, records: Readonly<Record<string, unknown>>): ChangelogRecord[] {
  const names = namesOf(identity);
  return Object.entries(records).flatMap(([key, value]) => {
    const source = sourceIn(key);
    const version = typeof value === "string" ? /^v?(\d+\.\d+\.\d+)/.exec(value)?.[1] : undefined;
    return version && typeof source === "string" && names.has(npmName(source)) ? [{ key, version }] : [];
  });
}
