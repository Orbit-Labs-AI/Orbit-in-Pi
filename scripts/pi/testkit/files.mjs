import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanUp } from "./cleanup.mjs";

/** A folder that goes with the test; macOS links its temporary folder, so the path is the real one. */
export function tempDir(t, prefix = "orbit-test-") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanUp(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}

/** Writes files below `root`: strings and buffers as they are, everything else as JSON. */
export function writeFiles(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    const raw = typeof content === "string" || ArrayBuffer.isView(content);
    writeFileSync(path, raw ? content : `${JSON.stringify(content, null, 2)}\n`);
  }
  return root;
}

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** The records of a JSON Lines file, such as a session; none while it does not exist. */
export function readLines(path) {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

/** Sets environment variables for one test; undefined removes one. */
export function setEnv(t, variables) {
  const before = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  const apply = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  apply(variables);
  cleanUp(t, () => apply(before));
}
