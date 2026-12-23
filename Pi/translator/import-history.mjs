#!/usr/bin/env node
// One-time migration of existing local bilingual records. Does not rewrite a
// host's session, editor history, or any model-visible message.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ENTRY_TYPE } from "./pi/history.mjs";
import { isMainModule } from "./shared/file-update.mjs";
import { createHistory, historyPath, readRecords } from "./shared/history.mjs";

export function importHistory(root, history = createHistory(historyPath())) {
  let imported = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        for (const record of readRecords(path)) {
          // Pi custom entries and Pi journal records.
          const data =
            record.type === "custom" && record.customType === ENTRY_TYPE
              ? record.data
              : record.type === "prompt_translation"
                ? record
                : undefined;
          if (
            !data ||
            data.error ||
            (data.status && data.status !== "translated") ||
            typeof data.original !== "string" ||
            typeof data.translated !== "string" ||
            !data.translated.trim()
          )
            continue;
          if (!history.get(data.original)) {
            history.put({ ...data, status: "translated", importedFrom: path });
            if (history.get(data.original)) imported++;
          }
        }
      }
    }
  };
  walk(root);
  return imported;
}
if (isMainModule(import.meta.url)) {
  const root = process.argv[2] || join(homedir(), ".pi/agent/sessions");
  console.log(
    `Imported ${importHistory(root)} existing translations into ${historyPath()}. Original session/history files unchanged.`,
  );
}
