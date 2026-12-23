#!/usr/bin/env node
import { lstatSync, mkdirSync, readdirSync, readlinkSync, rmdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain, print, runMain, toolArgument } from "./cli.mjs";
import { HOST_PACKAGES, host, hostPackageDir } from "./host.mjs";

function linkTarget(path) {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  } catch {
    return undefined;
  }
}

/**
 * Link the host's packages into <toolDir>/node_modules for editors and language servers. Installed packages
 * are left alone; returns what this call created, links and directories, so a caller can remove exactly that.
 */
export function linkHostTypes(toolDir, from = host()) {
  const created = [];
  for (const name of HOST_PACKAGES) {
    const link = join(toolDir, "node_modules", ...name.split("/"));
    const target = hostPackageDir(name, from);
    const current = linkTarget(link);
    if (current === null || current === target) continue;
    if (current !== undefined) rmSync(link, { force: true });
    const firstDir = mkdirSync(dirname(link), { recursive: true });
    if (firstDir) created.push({ path: firstDir, kind: "dir" });
    symlinkSync(target, link, "dir");
    created.push({ path: link, kind: "link" });
  }
  return created;
}

/** Remove what linkHostTypes created: its links, then its directories once they are empty. */
export function unlinkHostTypes(created) {
  for (const { path, kind } of created.toReversed()) {
    if (kind === "link" && linkTarget(path)) rmSync(path, { force: true });
    if (kind === "dir") removeEmptyTree(path);
  }
}

function removeEmptyTree(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) if (entry.isDirectory()) removeEmptyTree(join(dir, entry.name));
  try {
    rmdirSync(dir);
  } catch {
    // Not empty: something else lives here now.
  }
}

if (isMain(import.meta.url)) {
  await runMain((argv) => {
    const toolDir = toolArgument(argv);
    const links = linkHostTypes(toolDir).filter((entry) => entry.kind === "link");
    print(
      links.length
        ? `Linked ${links.length} host packages into ${join(toolDir, "node_modules")}.`
        : "Host packages are already linked.",
    );
    return 0;
  });
}
