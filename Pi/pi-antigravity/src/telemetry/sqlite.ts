import { createRequire } from "node:module";
import { changedAt, fileStamp } from "../state/files.ts";

export type SqliteRow = Record<string, unknown>;

export interface SqliteDatabase {
  prepare(sql: string): { all(...params: unknown[]): SqliteRow[] };
  close(): void;
}

type SqliteModule = { DatabaseSync: new (file: string, options: { readOnly: boolean }) => SqliteDatabase };

let loaded: SqliteModule | null | undefined;

/** Node's SQLite; null in a Pi built into one binary that lacks it. Usage then comes from AGY's own counts alone. */
function sqlite(): SqliteModule | null {
  if (loaded === undefined)
    try {
      loaded = createRequire(import.meta.url)("node:sqlite") as SqliteModule;
    } catch {
      loaded = null;
    }
  return loaded;
}

export const hasSqlite = (): boolean => sqlite() !== null;

/** Opens a database only to read; undefined while it is locked, is being made, or is none. */
export function openDatabase(file: string): SqliteDatabase | undefined {
  try {
    const module = sqlite();
    return module ? new module.DatabaseSync(file, { readOnly: true }) : undefined;
  } catch {
    return undefined;
  }
}

/** Changes with the database or its write-ahead log; empty while there is no database. */
export function databaseStamp(file: string): string {
  const [stamp, log] = [fileStamp(file), `${file}-wal`];
  // An empty one comes from looking: SQLite makes it for whoever opens the database.
  return stamp && `${stamp}|${changedAt(log) ? fileStamp(log) : ""}`;
}
