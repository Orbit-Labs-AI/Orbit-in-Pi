import { lstatSync } from "node:fs";
import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { formatBytes } from "../kit/text.ts";

/** Count the databases and SQLite side files on demand, without opening them or following links. */
export async function conversationSize(appDataDir: string): Promise<string> {
  const directory = join(appDataDir, "conversations");
  let bytes = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (!entry.isFile() || !/\.db(?:-wal|-shm|-journal)?$/.test(entry.name)) continue;
      const file = lstatSync(join(directory, entry.name), { throwIfNoEntry: false });
      if (file?.isFile()) bytes += file.size;
    }
    return formatBytes(bytes);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? formatBytes(0) : "size unavailable";
  }
}
