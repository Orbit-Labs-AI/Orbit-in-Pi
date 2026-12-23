import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HOST_PACKAGES } from "../host.mjs";
import { npmPack } from "../pack.mjs";
import { packageRoot } from "../runtime.mjs";

const unpacked = new Map();

/** A tool as npm installs it: packed, unpacked under node_modules, with this checkout's dependencies. Once per process. */
export function packedTool(toolDir) {
  const known = unpacked.get(toolDir);
  if (known) return known;
  const { name } = JSON.parse(readFileSync(join(toolDir, "package.json"), "utf8"));
  const base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-packed-")));
  process.once("exit", () => rmSync(base, { recursive: true, force: true }));
  const { filename } = npmPack(toolDir, { destination: base });
  const target = join(base, "node_modules", ...name.split("/"));
  mkdirSync(target, { recursive: true });
  execFileSync("tar", ["-xzf", join(base, filename), "--strip-components=1", "-C", target]);
  const pkg = JSON.parse(readFileSync(join(target, "package.json"), "utf8"));
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
    if (HOST_PACKAGES.includes(name)) continue;
    const path = join(target, "node_modules", name);
    let installed;
    try {
      installed = packageRoot(realpathSync(toolDir), name);
    } catch (error) {
      if (pkg.optionalDependencies?.[name] || pkg.peerDependenciesMeta?.[name]?.optional) continue;
      throw error;
    }
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(installed, path, "dir");
  }
  unpacked.set(toolDir, target);
  return target;
}
