import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DefaultPackageManager, SettingsManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readJsonRecord, type JsonRecord } from "../json.ts";
import type { PackageIdentity } from "../package.ts";
import { dropGlobalEntries, guardedSettings, persist } from "./pi-settings.ts";
import {
  changelogKey,
  changelogRecords,
  loadedCopies,
  onlySources,
  ownSources,
  recordsOf,
  registeredSources,
  runsFromNpm,
  sourceOf,
  type ChangelogRecord,
  type Source,
} from "./sources.ts";
import { isVersion, npmName } from "./versions.ts";

type Packages = ReturnType<SettingsManager["getPackages"]>;
type Scope = Source["scope"];

/** An npm copy on the disk; without a version its files are missing. */
export interface Install extends Source {
  readonly version?: string;
}

function disable(item: Packages[number], entry: string): Packages[number] {
  const pkg = typeof item === "string" ? { source: item } : item;
  const paths = pkg.extensions;
  // An empty list disables everything. A nonempty one with just an exclusion would enable all the other entries.
  if (paths?.length === 0 && pkg.autoload !== false) return pkg;
  const keep = (paths ?? []).filter((path) => !/^[!+-]/.test(path) || path.slice(1).replace(/^\.\//, "") !== entry);
  return { ...pkg, extensions: [...keep, "-" + entry] };
}

export class Registrations {
  readonly settings: SettingsManager;
  readonly #identity: PackageIdentity;
  readonly #folders: { readonly cwd: string; readonly agentDir: string };
  readonly #manager: DefaultPackageManager;
  readonly #npm: boolean;
  #known: readonly Source[];

  constructor(ctx: ExtensionContext, agentDir: string, identity: PackageIdentity) {
    this.#identity = identity;
    this.#folders = { cwd: ctx.cwd, agentDir };
    this.settings = guardedSettings(ctx, agentDir);
    this.#manager = this.#managerOf(this.settings);
    const candidates = this.#candidates();
    this.#npm = runsFromNpm(candidates, identity, this.#manager);
    this.#known = this.#own(candidates);
  }

  #managerOf(settingsManager: SettingsManager): DefaultPackageManager {
    return new DefaultPackageManager({ ...this.#folders, settingsManager, commandOutput: "capture" });
  }

  get bundleEntry(): string | undefined {
    return this.#identity.bundleEntry;
  }

  /** The package's sources as they were when the user was asked. */
  get sources(): readonly Source[] {
    return this.#known;
  }

  /** Where else the plugin runs from, here or in a project with settings of its own: it goes on there without these. */
  async others(plugin: PackageIdentity): Promise<Source[]> {
    const { cwd, agentDir } = this.#folders;
    const everywhere = this.#managerOf(SettingsManager.create(cwd, agentDir, { projectTrusted: false }));
    const own = new Set(this.#known.map(changelogKey));
    const copies = [...(await loadedCopies(this.#manager, plugin)), ...(await loadedCopies(everywhere, plugin))];
    return [...new Map(copies.map((copy) => [changelogKey(copy), copy]))].flatMap(([key, copy]) =>
      own.has(key) ? [] : [copy],
    );
  }

  /** Reads the settings again after a question or a slow command: other changes carry through, a changed target needs a new answer. */
  async refresh(): Promise<void> {
    await this.settings.reload();
    await persist(this.settings);
    const keys = (sources: readonly Source[]): string => sources.map(changelogKey).sort().join("\n");
    if (keys(this.#own()) !== keys(this.#known)) throw new Error("Package registrations changed; retry the command.");
  }

  /** The npm copies behind the registrations. A project's filter over the user's package has no copy of its own. */
  get installs(): readonly Install[] {
    const names = (scope: Scope): (string | undefined)[] =>
      this.#packages(scope).map((item) => npmName(sourceOf(item)));
    const filters = this.#packages("project").flatMap((item) =>
      typeof item === "object" && item.autoload === false && names("user").includes(npmName(item.source))
        ? [item.source]
        : [],
    );
    return this.#known.flatMap(({ source, scope }) => {
      if (!npmName(source) || (scope === "project" && filters.includes(source))) return [];
      const { version } = this.#manifest(source, scope);
      return [{ source, scope, ...(isVersion(version) ? { version } : {}) }];
    });
  }

  /** The copy that is running, even if another scope has the same package at the same version. */
  get currentInstall(): Install | undefined {
    const installs = this.installs;
    if (installs.length < 2) return installs[0];
    return installs.find((item) => item.version && runsFromNpm([item], this.#identity, this.#manager));
  }

  /** Pi updates both scopes even when its version lookup fails. Offer only the copies the user agreed to update. */
  async updateInPlace(sources: readonly Source[]): Promise<void> {
    await this.#managerOf(onlySources(this.settings, sources)).update();
  }

  async install(target: string, { scope }: Source): Promise<void> {
    await this.#manager.install(target, { local: scope === "project" });
  }

  verify(target: string, scope: Scope, version: string): void {
    const manifest = this.#manifest(target, scope);
    if (manifest.name !== this.#identity.packageName || manifest.version !== version)
      throw new Error(`Pi did not install ${target} in ${scope} scope; check the configured version or range`);
  }

  #manifest(source: string, scope: Scope): JsonRecord {
    const root = this.#manager.getInstalledPath(source, scope);
    return root ? readJsonRecord(join(root, "package.json")) : {};
  }

  async replace(from: Source, target: string, seen: string): Promise<void> {
    const packages = this.#packages(from.scope).map((item) => {
      if (sourceOf(item) !== from.source) return item;
      return typeof item === "string" ? target : { ...item, source: target };
    });
    const expected = this.#known.map((item) =>
      changelogKey(item) === changelogKey(from) ? { ...from, source: target } : item,
    );
    this.#carryChangelogRecord(from, target, seen);
    await this.#commit(new Map([[from.scope, packages]]), expected);
  }

  /** Unregisters before any file goes: Pi's own order leaves a registered package without files when the write fails. */
  async unregister(): Promise<void> {
    const changes = new Map<Scope, Packages>();
    const entry = this.bundleEntry;
    for (const scope of new Set(this.#known.map((item) => item.scope))) {
      const sources = this.#known.filter((item) => item.scope === scope).map((item) => item.source);
      const current = this.#packages(scope);
      const kept = current.filter((item) => !sources.includes(sourceOf(item)));
      if (current.length - kept.length !== sources.length)
        throw new Error("Package registrations changed; retry the command.");
      changes.set(
        scope,
        entry ? current.map((item) => (sources.includes(sourceOf(item)) ? disable(item, entry) : item)) : kept,
      );
    }
    if (!entry)
      this.#dropChangelogRecords([...this.#known.map(changelogKey), ...this.#recorded().map(({ key }) => key)]);
    await this.#commit(changes, entry ? this.#known : []);
  }

  #packages(scope: Scope): Packages {
    const settings = scope === "project" ? this.settings.getProjectSettings() : this.settings.getGlobalSettings();
    return settings.packages ?? [];
  }

  async #commit(changes: Map<Scope, Packages>, expected: readonly Source[]): Promise<void> {
    for (const [scope, packages] of changes) {
      if (scope === "project") this.settings.setProjectPackages(packages);
      else this.settings.setPackages(packages);
    }
    await persist(this.settings);
    await this.settings.reload();
    await persist(this.settings);
    for (const [scope, packages] of changes) {
      if (!isDeepStrictEqual(this.#packages(scope), packages)) throw new Error("Package registrations were not saved.");
    }
    const own = this.#own();
    if (!isDeepStrictEqual(own.map(changelogKey).sort(), expected.map(changelogKey).sort()))
      throw new Error("Package registrations changed; retry the command.");
    this.#known = own;
  }

  async deleteFiles({ source, scope }: Source): Promise<void> {
    if (this.bundleEntry) return;
    await this.#manager.remove(source, { local: scope === "project" });
  }

  #candidates(): Source[] {
    return ownSources(registeredSources(this.settings, this.#manager), this.#identity);
  }

  // An npm rename changes the folder. The owner stays the one that asked the question.
  #own(candidates = this.#candidates()): Source[] {
    return candidates.filter(({ source }) => Boolean(npmName(source)) === this.#npm);
  }

  /** Pi raises a record only to a higher number. Without a write, the notes of this start come again at the next. */
  async recordChangelog(keys: readonly string[], version: string): Promise<void> {
    const records = changelogRecords(this.settings.getGlobalSettings());
    for (const key of keys) if (records[key] !== version) this.settings.setExtensionChangelogVersion(key, version);
    await this.settings.flush();
  }

  #recorded(): ChangelogRecord[] {
    if (!this.#npm) return [];
    return recordsOf(this.#identity, changelogRecords(this.settings.getGlobalSettings()));
  }

  #carryChangelogRecord(from: Source, target: string, seen: string): void {
    const moved = { source: target, scope: from.scope };
    if (changelogKey(from) === changelogKey(moved)) return;
    const recorded = changelogRecords(this.settings.getGlobalSettings())[changelogKey(from)];
    const known = typeof recorded === "string" && /^v?\d+\.\d+\.\d+/.test(recorded);
    this.settings.setExtensionChangelogVersion(changelogKey(moved), known ? recorded : seen);
    this.#dropChangelogRecords([changelogKey(from)]);
  }

  #dropChangelogRecords(keys: readonly string[]): void {
    const records = changelogRecords(this.settings.getGlobalSettings());
    dropGlobalEntries(
      this.settings,
      ["extensionChangelogVersions"],
      keys.filter((key) => key in records),
    );
  }
}
