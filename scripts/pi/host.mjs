import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

export const SDK_PACKAGE = "@earendil-works/pi-coding-agent";
export const HOST_PACKAGES = [SDK_PACKAGE, "@earendil-works/pi-ai", "@earendil-works/pi-tui", "typebox", "@types/node"];

export class HostNotFoundError extends Error {
  constructor(tried) {
    super(
      "Pi host not found. Tried:\n" +
        tried.map((line) => `  - ${line}`).join("\n") +
        "\nInstall Pi, or set PI_SDK_PATH to <pi-coding-agent>/dist/index.js.",
    );
    this.name = "HostNotFoundError";
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function expandHome(path, home) {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/** The SDK entry of a package directory or an entry file. */
function sdkEntryOf(path) {
  if (isFile(path)) return realpathSync(path);
  const entry = join(path, "dist", "index.js");
  return isFile(entry) ? realpathSync(entry) : undefined;
}

function fromEnv(env, home, tried) {
  const value = env.PI_SDK_PATH?.trim();
  if (!value) {
    tried.push("PI_SDK_PATH (unset)");
    return undefined;
  }
  const entry = sdkEntryOf(resolve(expandHome(value, home)));
  if (!entry) throw new HostNotFoundError([...tried, `PI_SDK_PATH=${value} (no such SDK entry)`]);
  return { entry, source: "PI_SDK_PATH" };
}

function managedInstallEntry(agentDir) {
  const installDir = join(agentDir, "install");
  let version;
  try {
    version = readFileSync(join(installDir, "current-version"), "utf8").trim();
  } catch {
    return undefined;
  }
  return sdkEntryOf(join(installDir, "releases", version, "node_modules", ...SDK_PACKAGE.split("/")));
}

function fromManagedInstall(home, tried) {
  const agentDir = join(home, ".pi", "agent");
  const entry = managedInstallEntry(agentDir);
  if (!entry) {
    tried.push(`${join(agentDir, "install", "current-version")} (missing or no SDK)`);
    return undefined;
  }
  return { entry, source: "managed install" };
}

/** A pi launcher on PATH: a managed launcher in <agent>/bin, or the npm package's own CLI. */
function entryFromLauncher(launcher) {
  let real;
  try {
    real = realpathSync(launcher);
  } catch {
    return undefined;
  }
  const managed = managedInstallEntry(dirname(dirname(real)));
  if (managed) return managed;
  for (let dir = dirname(real); dir !== dirname(dir); dir = dirname(dir)) {
    if (readJson(join(dir, "package.json"))?.name === SDK_PACKAGE) return sdkEntryOf(dir);
  }
  return undefined;
}

function fromPath(env, tried) {
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const launcher = join(dir, "pi");
    if (!existsSync(launcher)) continue;
    const entry = entryFromLauncher(launcher);
    if (entry) return { entry, source: `pi on PATH (${launcher})` };
  }
  tried.push("pi on PATH (not found)");
  return undefined;
}

/**
 * One host discovery for every tool: PI_SDK_PATH, then ~/.pi/agent/install/current-version, then pi on PATH.
 * Throws HostNotFoundError, never returns a partial host: required host tests fail instead of skipping.
 */
export function discoverHost({ env = process.env, home = homedir() } = {}) {
  const tried = [];
  const found = fromEnv(env, home, tried) ?? fromManagedInstall(home, tried) ?? fromPath(env, tried);
  if (!found) throw new HostNotFoundError(tried);
  const sdkDir = dirname(dirname(found.entry));
  const version = readJson(join(sdkDir, "package.json"))?.version;
  return { sdkEntry: found.entry, sdkDir, version, source: found.source };
}

let cached;

/** The discovered host of this process, found once. */
export function host() {
  cached ??= discoverHost();
  return cached;
}

/** The directory of a package as the host resolves it; the SDK resolves to itself. */
export function hostPackageDir(name, from = host()) {
  if (name === SDK_PACKAGE) return from.sdkDir;
  for (const root of createRequire(from.sdkEntry).resolve.paths(name) ?? []) {
    const dir = join(root, name);
    if (isFile(join(dir, "package.json"))) return realpathSync(dir);
  }
  throw new Error(`${name} is not installed next to the Pi SDK at ${from.sdkDir}.`);
}

function exportedTypes(manifest) {
  const root = manifest.exports?.["."] ?? manifest.exports;
  if (typeof root !== "object" || root === null) return undefined;
  return root.types ?? root.import?.types ?? root.default?.types;
}

/** The declaration entry of a host package. */
export function hostTypesEntry(name, from = host()) {
  const dir = hostPackageDir(name, from);
  const manifest = readJson(join(dir, "package.json")) ?? {};
  const candidates = [
    manifest.types,
    manifest.typings,
    exportedTypes(manifest),
    "dist/index.d.ts",
    "build/index.d.mts",
    "index.d.ts",
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && isFile(join(dir, candidate))) return join(dir, candidate);
  }
  throw new Error(`${name} at ${dir} has no type declarations.`);
}

function onPath(name, env) {
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

/** A TypeScript compiler: PI_TSC_PATH, the tool's own, the repository's, Pi's language tooling, then tsc on PATH. */
export function findTsc({ toolDir, env = process.env, home = homedir(), repository = REPO_ROOT } = {}) {
  const candidates = [
    env.PI_TSC_PATH && (isAbsolute(env.PI_TSC_PATH) ? env.PI_TSC_PATH : resolve(env.PI_TSC_PATH)),
    toolDir && join(toolDir, "node_modules", "typescript", "bin", "tsc"),
    join(repository, "node_modules", "typescript", "bin", "tsc"),
    join(home, ".pi", "agent", "local", "lsp", "node_modules", "typescript", "bin", "tsc"),
  ];
  const found = candidates.find((candidate) => candidate && isFile(candidate));
  if (found) return { command: process.execPath, args: [found], path: found };
  const binary = onPath("tsc", env);
  if (binary) return { command: binary, args: [], path: binary };
  throw new Error("No TypeScript compiler found: set PI_TSC_PATH, or install typescript.");
}
