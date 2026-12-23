import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { closure, ModuleGraph, walk } from "./imports.mjs";

export const LANES = ["unit", "integration", "e2e", "package"];
const HARNESS = dirname(fileURLToPath(import.meta.url));
const TEST_FILE = /\.test\.(?:mjs|js|ts|mts)$/;

const inside = (folder, path) => path === folder || path.startsWith(folder + sep);

export function laneFiles(toolDir, lane) {
  return walk(join(toolDir, "test", lane))
    .filter((path) => TEST_FILE.test(path))
    .sort();
}

/** The test files whose path below test/ holds one of the words: an area such as `viewer`, or a whole name. */
export function matching(toolDir, files, words) {
  if (!words.length) return files;
  return files.filter((file) => words.some((word) => relative(join(toolDir, "test"), file).includes(word)));
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function defaultBase(cwd) {
  for (const ref of ["origin/main", "main"]) {
    try {
      return git(cwd, "merge-base", "HEAD", ref);
    } catch {
      // The next name.
    }
  }
  return "HEAD";
}

/** What changed since `base`, committed or not, untracked files included. */
export function changedFiles(cwd, base = defaultBase(cwd)) {
  const top = realpathSync(git(cwd, "rev-parse", "--show-toplevel"));
  const tracked = git(top, "diff", "--no-renames", "--name-only", base).split("\n");
  const untracked = git(top, "ls-files", "--others", "--exclude-standard").split("\n");
  return { base, files: [...new Set([...tracked, ...untracked].filter(Boolean))].map((file) => join(top, file)) };
}

/** Whether a changed file is about the package itself: its manifest, README or changelog. */
const isMetadata = (toolDir, path) =>
  inside(toolDir, path) && !/^(?:src|test|index\.ts)(?:$|[\\/])/.test(relative(toolDir, path));

/** The tests a change reaches. A change to the harness reaches all, one to the package's metadata the package lane. */
export function affected(toolDir, lane, files, changed) {
  const root = realpathSync(toolDir);
  const inTest = (path) => inside(join(HARNESS, "test"), path);
  if (changed.some((path) => inside(HARNESS, path) && !inTest(path) && !inside(join(HARNESS, "testkit"), path)))
    return files;
  if (lane === "package" && changed.some((path) => isMetadata(root, path))) return files;
  const graph = new ModuleGraph(root);
  const dependencies = (file) => graph.dependencies(file);
  const wanted = new Set(changed);
  return files.filter((file) => [...closure([realpathSync(file)], dependencies)].some((path) => wanted.has(path)));
}

/** Where the files that failed last are remembered, one list for each tool. */
function memory(toolDir) {
  const id = createHash("sha256").update(realpathSync(toolDir)).digest("hex").slice(0, 16);
  return join(tmpdir(), `orbit-failed-${id}.json`);
}

export function rememberFailed(toolDir, files) {
  writeFileSync(memory(toolDir), JSON.stringify(files));
}

export function failedBefore(toolDir) {
  try {
    return JSON.parse(readFileSync(memory(toolDir), "utf8")).filter((file) => existsSync(file));
  } catch {
    return [];
  }
}

const REPOSITORY = join(HARNESS, "..", "..");

/** Every folder with tests under the shared harness. */
export function allTools(root = REPOSITORY) {
  return ["Pi", "MCP"].flatMap((category) =>
    walk(join(root, category))
      .filter(
        (path) => basename(path) === "package.json" && relative(join(root, category), path).split(sep).length === 2,
      )
      .filter((path) => /scripts\/pi\/test\.mjs/.test(JSON.parse(readFileSync(path, "utf8")).scripts?.test ?? ""))
      .map((path) => dirname(path)),
  );
}
