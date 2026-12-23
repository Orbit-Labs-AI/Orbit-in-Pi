import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, readJsonRecord } from "./json.ts";

export interface PackageIdentity {
  readonly product: string;
  /** Its slash command, without the slash. */
  readonly command: string;
  readonly packageName: string;
  readonly legacyPackageNames: readonly string[];
  readonly version: string;
  /** Its folder in Pi's agent directory. */
  readonly dataDir: string;
  readonly root: string;
  readonly bundleEntry?: string;
}

interface PackageNames {
  readonly product: string;
  readonly command: string;
  readonly dataDir: string;
  readonly legacyPackageNames?: readonly string[];
}

/** `moduleUrl` is the `import.meta.url` of a module directly in `src/`; name and version come from package.json. */
export function definePackage(moduleUrl: string, names: PackageNames): PackageIdentity {
  const root = dirname(dirname(fileURLToPath(moduleUrl)));
  const file = join(root, "package.json");
  const manifest: { name?: unknown; version?: unknown } = JSON.parse(readFileSync(file, "utf8"));
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
    throw new Error(`${file} has no name or version; reinstall ${names.product}.`);
  }
  return Object.freeze({
    legacyPackageNames: [],
    ...names,
    packageName: manifest.name,
    version: manifest.version,
    root,
  });
}

/** The enclosing package owns updates and registration; settings and state still belong to the plugin. */
export function installationOf(plugin: PackageIdentity): PackageIdentity {
  const root = dirname(dirname(plugin.root));
  const { name, version, pi } = readJsonRecord(join(root, "package.json"));
  if (name !== "@orbit-labs-ai/orbit-in-pi" || typeof version !== "string") return plugin;
  const prefix = relative(root, plugin.root).split(sep).join("/") + "/";
  const entries: unknown[] = isRecord(pi) && Array.isArray(pi.extensions) ? pi.extensions : [];
  const entry = entries.find((value) => typeof value === "string" && value.replace(/^\.\//, "").startsWith(prefix));
  if (typeof entry !== "string") return plugin;
  return {
    ...plugin,
    product: "Orbit in Pi",
    packageName: name,
    legacyPackageNames: [],
    version,
    root,
    bundleEntry: entry.replace(/^\.\//, ""),
  };
}

export function slash(identity: Pick<PackageIdentity, "command">, subcommand = ""): string {
  return subcommand ? `/${identity.command} ${subcommand}` : `/${identity.command}`;
}

export function dataDirectory(agentDir: string, identity: Pick<PackageIdentity, "dataDir">): string {
  return join(agentDir, identity.dataDir);
}
