import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { IDENTITY } from "../identity.ts";

const folders = new Map<string, string>();

/** A package's folder: vendored with the plugin, or a dependency npm put wherever it wanted. */
export function packageFolder(name: string): string {
  const known = folders.get(name);
  if (known) return known;
  const vendored = join(IDENTITY.root, "vendor", name);
  const installed =
    createRequire(import.meta.url)
      .resolve.paths(name)
      ?.map((folder) => join(folder, name)) ?? [];
  // The checkout can hold just the notices; packing adds the browser build and its license.
  const found = existsSync(join(vendored, "LICENSE")) ? vendored : installed.find((folder) => existsSync(folder));
  if (!found) throw new Error(`${name} is missing; reinstall ${IDENTITY.product}.`);
  const folder = realpathSync(found);
  folders.set(name, folder);
  return folder;
}

export const mermaidBundle = () => join(packageFolder("mermaid"), "dist", "mermaid.min.js");
