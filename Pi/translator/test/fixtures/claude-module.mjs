import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { pathToFileURL } from "node:url";

const root = mkdtempSync(join(tmpdir(), "translator-hooks-"));
writeFileSync(join(root, "package.json"), '{"type":"module"}');
after(() => rmSync(root, { recursive: true, force: true }));

// Claude reloads the whole module graph. A query on register.js alone reuses its imports.
export function freshHooks() {
  const dir = mkdtempSync(join(root, "copy-"));
  cpSync(new URL("../../claude-code/hooks", import.meta.url), dir, { recursive: true });
  return import(pathToFileURL(join(dir, "register.js")).href);
}
