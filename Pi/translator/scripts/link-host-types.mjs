import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Links the installed Pi SDK and the type packages it ships into node_modules/, so an editor or
// language server can check pi/index.ts. The links are local and ignored by Git.
function sdkEntry() {
  if (process.env.PI_SDK_PATH) return resolve(process.env.PI_SDK_PATH);
  const install = join(homedir(), ".pi/agent/install");
  const version = readFileSync(join(install, "current-version"), "utf8").trim();
  return join(install, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
}

const sdk = realpathSync(sdkEntry());
const root = fileURLToPath(new URL("..", import.meta.url));
const packages = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@earendil-works/pi-tui", "@types/node"];

function hostPackageDir(name) {
  for (const base of createRequire(sdk).resolve.paths(name) ?? []) {
    const dir = join(base, name);
    if (existsSync(join(dir, "package.json"))) return realpathSync(dir);
  }
  throw new Error(`Cannot find ${name} next to the Pi SDK at ${sdk}; set PI_SDK_PATH to its dist/index.js.`);
}

for (const name of packages) {
  const path = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(path), { recursive: true });
  let replace = true;
  try {
    replace = lstatSync(path).isSymbolicLink();
  } catch {
    // The link does not exist yet.
  }
  if (!replace) continue;
  rmSync(path, { force: true });
  symlinkSync(hostPackageDir(name), path, "dir");
}
process.stdout.write(`Linked ${packages.length} host packages into node_modules/\n`);
