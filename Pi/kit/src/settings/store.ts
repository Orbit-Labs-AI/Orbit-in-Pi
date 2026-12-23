import { join } from "node:path";
import { isRecord, readJsonFile, editJsonFile, synchronous, type JsonRecord } from "../json.ts";
import { dataDirectory, type PackageIdentity } from "../package.ts";
import type { Setting } from "./setting.ts";

/** `<group>.<name>`; the file nests the names under their group. */
type SettingKey = `${string}.${string}`;

export type SettingsSchema = Readonly<Record<SettingKey, Setting>>;
export type SettingValues<S extends SettingsSchema> = { [K in keyof S]: S[K] extends Setting<infer T> ? T : never };
export type KeyOf<S extends SettingsSchema> = Extract<keyof S, SettingKey>;

interface SettingsOptions {
  readonly agentDir: string;
  readonly identity: Pick<PackageIdentity, "product" | "dataDir">;
  /** Written as `schema`; a file with a higher one comes from a newer release and is left alone. */
  readonly revision?: number;
  migrate?(record: JsonRecord, from: number): void;
  /** Whether a set variable beats the file, or only fills in for it. */
  readonly environment?: "override" | "fallback";
  readonly env?: Readonly<Record<string, string | undefined>>;
}

type SettingSource = "file" | "environment" | "default";
type Resolved<S extends SettingsSchema> = Partial<Record<KeyOf<S>, { value: unknown; source: SettingSource }>>;

export class SettingsStore<S extends SettingsSchema> {
  readonly file: string;
  readonly schema: S;
  readonly #options: SettingsOptions;
  readonly #listeners = new Set<(keys: readonly KeyOf<S>[]) => void>();
  #record: JsonRecord = {};
  #values: Resolved<S> = {};
  #warnings: string[] = [];
  #problem: string | undefined;
  #frozen = false;

  constructor(schema: S & Record<Exclude<keyof S, SettingKey>, never>, options: SettingsOptions) {
    for (const key of Object.keys(schema)) {
      const { group, name } = split(key);
      if (!group || !name || group === "schema" || Object.hasOwn(Object.prototype, group))
        throw new Error(`Invalid setting key: ${key}. Use group.name.`);
    }
    if (options.revision !== undefined && (!Number.isSafeInteger(options.revision) || options.revision < 1))
      throw new Error("Invalid settings revision.");
    this.schema = schema;
    this.#options = options;
    this.file = join(dataDirectory(options.agentDir, options.identity), "config.json");
  }

  get keys(): readonly KeyOf<S>[] {
    return Object.keys(this.schema) as KeyOf<S>[];
  }

  get warnings(): readonly string[] {
    return this.#warnings;
  }

  /** Why the file is not used, such as a typo in it; nothing is written until that is fixed. */
  get problem(): string | undefined {
    return this.#problem;
  }

  load(): this {
    let read = readJsonFile(this.file);
    if (read.state === "read" && this.#options.migrate && this.#needsMigration(read.value)) {
      try {
        this.#edit();
        read = readJsonFile(this.file);
      } catch (error) {
        read = { state: "unreadable", reason: error instanceof Error ? error.message : "migration failed" };
      }
    }
    this.#warnings = [];
    this.#record = read.state === "read" ? read.value : {};
    this.#problem = read.state === "unreadable" ? read.reason : this.#newer(this.#record.schema);
    if (this.#problem) {
      this.#record = {};
      this.#warnings.push(`${this.file} is not used because ${this.#problem}; the defaults apply until it is fixed.`);
    }
    this.#values = Object.fromEntries(this.keys.map((key) => [key, this.#resolve(key)])) as Resolved<S>;
    return this;
  }

  setting<K extends KeyOf<S>>(key: K): S[K] {
    return this.schema[key];
  }

  has(key: string): key is KeyOf<S> {
    return Object.hasOwn(this.schema, key);
  }

  get<K extends KeyOf<S>>(key: K): SettingValues<S>[K] {
    return (this.#values[key]?.value ?? this.setting(key).fallback) as SettingValues<S>[K];
  }

  source(key: KeyOf<S>): SettingSource {
    return this.#values[key]?.source ?? "default";
  }

  isDefault(key: KeyOf<S>): boolean {
    return this.get(key) === this.setting(key).fallback;
  }

  shown(key: KeyOf<S>): string {
    return this.setting(key).format(this.get(key));
  }

  setInput<K extends KeyOf<S>>(key: K, input: string): boolean {
    const value = this.setting(key).parse(input);
    if (value === undefined) return false;
    this.#save(key, value);
    return true;
  }

  set<K extends KeyOf<S>>(key: K, value: NoInfer<SettingValues<S>[K]>): void {
    if (this.setting(key).decode(value) === undefined) throw new Error(`${key} takes ${this.setting(key).allowed}.`);
    this.#save(key, value);
  }

  #save(key: KeyOf<S>, value: Setting["fallback"]): void {
    this.#change([key], (record) => {
      const redundant =
        !this.setting(key).text.keepDefault &&
        value === this.setting(key).fallback &&
        this.#fromEnvironment(key) === undefined;
      this.#store(record, key, redundant ? undefined : value);
    });
  }

  reset(key?: KeyOf<S>): void {
    const keys = key ? [key] : this.keys;
    this.#change(keys, (record) => {
      for (const item of keys) this.#store(record, item, undefined);
    });
  }

  /** A part of the file the package manages itself, such as its accounts. */
  section(name: string): unknown {
    return structuredClone(this.#record[name]);
  }

  writeSection(name: string, value: unknown): void {
    this.updateSection(name, () => value);
  }

  updateSection(name: string, change: (current: unknown) => unknown): void {
    if (!name || name === "schema" || Object.hasOwn(Object.prototype, name)) throw new Error("Invalid section name.");
    this.#change([], (record) => {
      const current = record[name];
      const next = synchronous(change(structuredClone(current)));
      const fields = this.keys
        .flatMap((key) => [key, ...(this.setting(key).text.formerly ?? [])])
        .map(split)
        .filter((path) => path.group === name);
      if (!fields.length) {
        if (next === undefined) delete record[name];
        else record[name] = next;
        return;
      }
      if (next !== undefined && !isRecord(next)) throw new Error(`${name} contains settings and must be an object.`);
      const kept = { ...next };
      for (const field of fields) {
        if (isRecord(current) && Object.hasOwn(current, field.name)) kept[field.name] = current[field.name];
        else delete kept[field.name];
      }
      if (Object.keys(kept).length) record[name] = kept;
      else delete record[name];
    });
  }

  /** Called with the keys that were set or reset, whoever did it: the panel, a command or the package. */
  subscribe(listener: (keys: readonly KeyOf<S>[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** After an uninstall, a late change must not bring the deleted folder back. */
  freeze(): void {
    this.#frozen = true;
  }

  #newer(schema: unknown): string | undefined {
    if (schema !== undefined && (!Number.isSafeInteger(schema) || Number(schema) < 0))
      return "it has an invalid schema";
    const revision = this.#options.revision ?? 1;
    return typeof schema === "number" && schema > revision
      ? `a newer ${this.#options.identity.product} wrote it`
      : undefined;
  }

  #needsMigration(record: JsonRecord): boolean {
    return !this.#newer(record.schema) && (record.schema ?? 0) !== (this.#options.revision ?? 1);
  }

  #edit(edit?: (record: JsonRecord) => void): void {
    if (this.#frozen) throw new Error(`${this.#options.identity.product} was uninstalled; reload Pi.`);
    editJsonFile(this.file, (current) => {
      const record = current ?? {};
      const problem = this.#newer(record.schema);
      if (problem) throw new Error(`${this.file} was left as it is because ${problem}.`);
      if (current && this.#needsMigration(record))
        synchronous(this.#options.migrate?.(record, Number(record.schema ?? 0)));
      else if (!edit) return;
      edit?.(record);
      record.schema = this.#options.revision ?? 1;
      return record;
    });
  }

  #change(keys: readonly KeyOf<S>[], edit: (record: JsonRecord) => void): void {
    this.#edit(edit);
    this.load();
    if (keys.length) for (const listener of this.#listeners) listener(keys);
  }

  #store(record: JsonRecord, key: KeyOf<S>, value: unknown): void {
    for (const former of this.setting(key).text.formerly ?? []) remove(record, former);
    if (value === undefined) {
      remove(record, key);
      return;
    }
    const { group, name } = split(key);
    const held = record[group];
    record[group] = { ...(isRecord(held) ? held : {}), [name]: value };
  }

  #resolve(key: KeyOf<S>): { value: unknown; source: SettingSource } {
    const candidates: { value: unknown; source: SettingSource }[] = [
      { source: "file", value: this.#fromFile(key) },
      { source: "environment", value: this.#fromEnvironment(key) },
    ];
    if (this.#options.environment === "override") candidates.reverse();
    return (
      candidates.find(({ value }) => value !== undefined) ?? { source: "default", value: this.setting(key).fallback }
    );
  }

  #fromFile(key: KeyOf<S>): unknown {
    const setting = this.setting(key);
    for (const path of [key, ...(setting.text.formerly ?? [])]) {
      const stored = lookup(this.#record, path);
      if (stored === undefined) continue;
      const value = setting.decode(stored);
      if (value === undefined)
        this.#warnings.push(`Ignored invalid ${key} in ${this.file}; it takes ${setting.allowed}.`);
      return value;
    }
    return undefined;
  }

  #fromEnvironment(key: KeyOf<S>): unknown {
    const env = this.#options.env ?? process.env;
    for (const name of this.setting(key).text.env ?? []) {
      const raw = env[name]?.trim();
      const value = raw ? this.setting(key).parse(raw) : undefined;
      if (value !== undefined) return value;
    }
    return undefined;
  }
}

function split(path: string): { group: string; name: string } {
  const dot = path.indexOf(".");
  return dot < 0 ? { group: "", name: path } : { group: path.slice(0, dot), name: path.slice(dot + 1) };
}

function lookup(record: JsonRecord, path: string): unknown {
  const { group, name } = split(path);
  const container = group ? record[group] : record;
  return isRecord(container) && Object.hasOwn(container, name) ? container[name] : undefined;
}

function remove(record: JsonRecord, path: string): void {
  const { group, name } = split(path);
  if (!group) {
    delete record[name];
    return;
  }
  const container = record[group];
  if (!isRecord(container)) return;
  delete container[name];
  if (!Object.keys(container).length) delete record[group];
}
