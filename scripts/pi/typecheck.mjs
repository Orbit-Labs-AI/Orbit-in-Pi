#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { isMain, print, runMain, toolArgument } from "./cli.mjs";
import { findTsc, host, hostPackageDir, hostTypesEntry } from "./host.mjs";
import { parseJsonc } from "./jsonc.mjs";

const PI_PACKAGES = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@earendil-works/pi-tui"];

function absolute(toolDir, patterns) {
  return patterns?.map((pattern) => (isAbsolute(pattern) ? pattern : join(toolDir, pattern)));
}

/** Path mappings to the host's declarations, subpaths such as @earendil-works/pi-ai/providers/all included. */
export function hostPaths(from = host()) {
  const paths = {};
  for (const name of PI_PACKAGES) {
    const dir = hostPackageDir(name, from);
    paths[name] = [hostTypesEntry(name, from)];
    paths[`${name}/*`] = [join(dir, "dist", "*.d.ts"), join(dir, "dist", "*", "index.d.ts")];
  }
  paths.typebox = [hostTypesEntry("typebox", from)];
  return paths;
}

function typeRoots(toolDir, from) {
  const own = join(toolDir, "node_modules", "@types");
  return existsSync(join(own, "node")) ? [own] : [dirname(hostPackageDir("@types/node", from))];
}

/** A tsconfig.json with the options it inherits. */
function readTsconfig(file) {
  const config = parseJsonc(readFileSync(file, "utf8"), file);
  if (!config.extends) return config;
  const base = readTsconfig(join(dirname(file), config.extends));
  return { ...base, ...config, compilerOptions: { ...base.compilerOptions, ...config.compilerOptions } };
}

/** The tool's tsconfig.json with absolute file patterns, host path mappings and Node types; never emits. */
export function buildTsconfig(toolDir, from = host()) {
  const config = readTsconfig(join(toolDir, "tsconfig.json"));
  const options = config.compilerOptions ?? {};
  const generated = {
    compilerOptions: {
      ...options,
      noEmit: true,
      skipLibCheck: true,
      types: ["node"],
      typeRoots: typeRoots(toolDir, from),
      paths: { ...hostPaths(from), ...options.paths },
    },
  };
  for (const key of ["include", "exclude", "files"]) {
    const value = absolute(toolDir, config[key]);
    if (value) generated[key] = value;
  }
  if (!generated.include && !generated.files) generated.include = absolute(toolDir, ["index.ts", "src/**/*.ts"]);
  return generated;
}

export function typecheck(toolDir) {
  const dir = mkdtempSync(join(tmpdir(), "pi-typecheck-"));
  try {
    const file = join(dir, "tsconfig.json");
    writeFileSync(file, JSON.stringify(buildTsconfig(toolDir), null, 2));
    const tsc = findTsc({ toolDir });
    const started = Date.now();
    const result = spawnSync(tsc.command, [...tsc.args, "-p", file], { cwd: toolDir, stdio: "inherit" });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (result.status === 0) print(`typecheck: clean in ${seconds}s (${tsc.path})`);
    return result.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) await runMain((argv) => typecheck(toolArgument(argv)));
