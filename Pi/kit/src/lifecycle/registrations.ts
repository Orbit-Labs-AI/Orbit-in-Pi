import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  DefaultPackageManager,
  type ExtensionCommandContext,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { readJsonRecord } from "../json.ts";
import type { PackageIdentity } from "../package.ts";
import { dropGlobalEntries, guardedSettings, persist } from "./pi-settings.ts";
import { changelogKey, changelogRecords, ownSources, type Source } from "./sources.ts";

type Packages = ReturnType<SettingsManager["getPackages"]>;
type Scope = Source["scope"];
const nameOf = (item: Packages[number]): string => (typeof item === "string" ? item : item.source);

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
  readonly #manager: DefaultPackageManager;
  #known: readonly Source[];

  constructor(ctx: ExtensionCommandContext, agentDir: string, identity: PackageIdentity) {
    this.#identity = identity;
    this.settings = guardedSettings(ctx, agentDir);
    this.#manager = new DefaultPackageManager({
      cwd: ctx.cwd,
      agentDir,
      settingsManager: this.settings,
      commandOutput: "capture",
    });
    this.#known = this.#own();
  }

  get bundleEntry(): string | undefined {
    return this.#identity.bundleEntry;
  }

  /** The package's sources as they were when the user was asked. */
  get sources(): readonly Source[] {
    return this.#known;
  }

  /** Reads the settings again after a question or a slow command: other changes carry through, a changed target needs a new answer. */
  async refresh(): Promise<void> {
    await this.settings.reload();
    await persist(this.settings);
    const keys = (sources: readonly Source[]): string => sources.map(changelogKey).sort().join("\n");
    if (keys(this.#own()) !== keys(this.#known)) throw new Error("Package registrations changed; retry the command.");
  }

  /** npm runs for seconds, so the settings are written only afterwards, from their state then. */
  async updateInPlace({ source }: Source): Promise<void> {
    await this.#manager.update(source);
  }

  async install(target: string, { scope }: Source): Promise<void> {
    await this.#manager.install(target, { local: scope === "project" });
  }

  verify(target: string, scope: Scope, version: string): void {
    const root = this.#manager.getInstalledPath(target, scope);
    const manifest = root && readJsonRecord(join(root, "package.json"));
    if (!manifest || manifest.name !== this.#identity.packageName || manifest.version !== version)
      throw new Error(`Pi did not install ${target} in ${scope} scope; check the configured version or range`);
  }

  async replace(from: Source, target: string, seen: string): Promise<void> {
    const packages = this.#packages(from.scope).map((item) => {
      if (nameOf(item) !== from.source) return item;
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
      const kept = current.filter((entry) => !sources.includes(nameOf(entry)));
      if (current.length - kept.length !== sources.length)
        throw new Error("Package registrations changed; retry the command.");
      changes.set(
        scope,
        entry ? current.map((item) => (sources.includes(nameOf(item)) ? disable(item, entry) : item)) : kept,
      );
    }
    if (!entry) this.#dropChangelogRecords(this.#known);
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

  #own(): Source[] {
    return ownSources(this.#manager.listConfiguredPackages(), this.#identity);
  }

  #carryChangelogRecord(from: Source, target: string, seen: string): void {
    const moved = { source: target, scope: from.scope };
    if (changelogKey(from) === changelogKey(moved)) return;
    const recorded = changelogRecords(this.settings.getGlobalSettings())[changelogKey(from)];
    const known = typeof recorded === "string" && /^v?\d+\.\d+\.\d+/.test(recorded);
    this.settings.setExtensionChangelogVersion(changelogKey(moved), known ? recorded : seen);
    this.#dropChangelogRecords([from]);
  }

  #dropChangelogRecords(sources: readonly Source[]): void {
    const records = changelogRecords(this.settings.getGlobalSettings());
    dropGlobalEntries(
      this.settings,
      ["extensionChangelogVersions"],
      sources.map(changelogKey).filter((key) => key in records),
    );
  }
}
