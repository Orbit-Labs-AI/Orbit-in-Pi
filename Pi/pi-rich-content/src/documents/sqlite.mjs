import sqlite from "node:sqlite";
import { pathToFileURL } from "node:url";

export function snapshot(file) {
  const db = new sqlite.DatabaseSync(pathToFileURL(file).href + "?immutable=1", {
    readOnly: true,
    allowExtension: false,
    defensive: true,
    limits: { length: 64 * 1024 ** 2 },
  });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY");
    if (
      db.prepare("PRAGMA trusted_schema").get().trusted_schema !== 0 ||
      db.prepare("PRAGMA query_only").get().query_only !== 1
    )
      throw new Error("SQLite did not enable read-only preview protections.");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
