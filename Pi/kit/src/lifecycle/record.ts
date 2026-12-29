import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, editJsonFile, type JsonRecord } from "../json.ts";
import { dataDirectory, type PackageIdentity } from "../package.ts";
import { compareVersions, isVersion } from "./versions.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** What `state.json` says about the installation. Fields the package adds, such as what its setup installed, stay in `extra`. */
export interface VersionRecord {
  readonly version: string;
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly previousVersion?: string;
  readonly lastUpdateCheck?: string;
  readonly extra: Readonly<JsonRecord>;
}

function stamp(value: unknown): string | undefined {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function decode(data: JsonRecord): VersionRecord | undefined {
  const { schema, version, installedAt, updatedAt, previousVersion, lastUpdateCheck, ...extra } = data;
  const [installed, updated, checked] = [installedAt, updatedAt, lastUpdateCheck].map(stamp);
  if (schema !== 1 || !isVersion(version) || !installed || !updated) return undefined;
  return {
    version,
    installedAt: installed,
    updatedAt: updated,
    ...(isVersion(previousVersion) ? { previousVersion } : {}),
    ...(checked ? { lastUpdateCheck: checked } : {}),
    extra,
  };
}

/** `<agent dir>/<data dir>/state.json`: which version runs, since when, and when npm was asked last. */
export class VersionLog {
  readonly file: string;
  readonly #version: string;

  constructor(agentDir: string, identity: Pick<PackageIdentity, "dataDir" | "version">) {
    this.file = join(dataDirectory(agentDir, identity), "state.json");
    this.#version = identity.version;
  }

  read(): VersionRecord | undefined {
    const read = readJsonFile(this.file);
    return read.state === "read" ? decode(read.value) : undefined;
  }

  write(record: VersionRecord): void {
    editJsonFile(this.file, (current) => {
      if (current && !decode(current)) throw new Error(`Unsupported state in ${this.file}`);
      return encode(record);
    });
  }

  update(change: Partial<VersionRecord>): void {
    if (!existsSync(this.file)) return;
    editJsonFile(this.file, (current) => {
      const record = current && decode(current);
      return record ? encode({ ...record, ...change }) : undefined;
    });
  }

  start(now = new Date()): { firstRun: boolean; previous?: string } {
    let result: { firstRun: boolean; previous?: string } = { firstRun: false };
    try {
      editJsonFile(this.file, (current) => {
        const record = current && decode(current);
        if ((current && !record) || record?.version === this.#version) return;
        const at = now.toISOString();
        if (!record) result = { firstRun: true };
        else if (compareVersions(this.#version, record.version) > 0)
          result = { firstRun: false, previous: record.version };
        return encode(
          record
            ? { ...record, previousVersion: record.version, version: this.#version, updatedAt: at }
            : { version: this.#version, installedAt: at, updatedAt: at, extra: {} },
        );
      });
    } catch {
      return { firstRun: false };
    }
    return result;
  }

  checkDue(now = Date.now()): boolean {
    return due(this.read(), now);
  }

  reserveCheck(now: number): boolean {
    if (!existsSync(this.file)) return false;
    let reserved = false;
    try {
      editJsonFile(this.file, (current) => {
        const record = current && decode(current);
        if (!record || !due(record, now)) return;
        reserved = true;
        return encode({ ...record, lastUpdateCheck: new Date(now).toISOString() });
      });
    } catch {
      return false;
    }
    return reserved;
  }
}

function encode({ extra, ...record }: VersionRecord): JsonRecord {
  return { ...extra, schema: 1, ...record };
}

function due(record: VersionRecord | undefined, now: number): boolean {
  const last = Date.parse(record?.lastUpdateCheck ?? "");
  return !Number.isFinite(last) || now - last >= DAY_MS;
}
