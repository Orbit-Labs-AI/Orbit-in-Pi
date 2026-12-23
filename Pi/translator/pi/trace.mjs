import { appendFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// Pi defers creating its session file, so a failed first input needs a separate journal.
export function createTraceWriter(sessionManager, direction = "prompt") {
  const sessionFile = sessionManager.getSessionFile();
  const sessionId = sessionManager.getSessionId();
  const parentEntryId = sessionManager.getLeafId();
  const path = sessionFile ? join(dirname(sessionFile), `${direction}-translations`, basename(sessionFile)) : undefined;
  return {
    path,
    append(data) {
      if (!path) return;
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      // A failed flush must block input before dispatch.
      appendFileSync(
        path,
        JSON.stringify({
          type: `${direction}_translation`,
          schemaVersion: 1,
          timestamp: new Date().toISOString(),
          sessionId,
          sessionFile,
          parentEntryId,
          ...data,
        }) + "\n",
        { encoding: "utf8", mode: 0o600, flush: true },
      );
    },
  };
}
