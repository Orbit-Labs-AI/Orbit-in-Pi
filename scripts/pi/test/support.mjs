import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, tempDir, writeFiles } from "../testkit/files.mjs";

export { readJson, tempDir, writeFiles };
export const HARNESS = fileURLToPath(new URL("..", import.meta.url));

const PACKAGE = (name, extra = {}) => ({ name, version: "1.2.3", type: "module", ...extra });

/** A Pi install with the SDK and the packages Pi provides to extensions, under node_modules of root. */
export function fakeHost(root) {
  const modules = join(root, "node_modules");
  writeFiles(modules, {
    "@earendil-works/pi-coding-agent/package.json": PACKAGE("@earendil-works/pi-coding-agent", {
      exports: { ".": "./dist/index.js" },
      types: "dist/index.d.ts",
    }),
    "@earendil-works/pi-coding-agent/dist/index.js": 'export const marker = "sdk";\n',
    "@earendil-works/pi-coding-agent/dist/index.d.ts": "export declare const marker: string;\n",
    "@earendil-works/pi-ai/package.json": PACKAGE("@earendil-works/pi-ai", {
      exports: { ".": "./dist/index.js", "./providers/*": "./dist/providers/*.js" },
      types: "dist/index.d.ts",
    }),
    "@earendil-works/pi-ai/dist/index.js": 'export const marker = "ai";\n',
    "@earendil-works/pi-ai/dist/index.d.ts": "export declare const marker: string;\n",
    "@earendil-works/pi-ai/dist/providers/all.js": 'export const marker = "ai/providers/all";\n',
    "@earendil-works/pi-ai/dist/providers/all.d.ts": "export declare const marker: string;\n",
    "@earendil-works/pi-tui/package.json": PACKAGE("@earendil-works/pi-tui", {
      main: "dist/index.js",
      types: "dist/index.d.ts",
    }),
    "@earendil-works/pi-tui/dist/index.js": 'export const marker = "tui";\n',
    "@earendil-works/pi-tui/dist/index.d.ts": "export declare const marker: string;\n",
    "typebox/package.json": PACKAGE("typebox", {
      exports: { ".": { import: "./build/index.mjs", default: "./build/index.mjs" } },
    }),
    "typebox/build/index.mjs": 'export const marker = "typebox";\n',
    "typebox/build/index.d.mts": "export declare const marker: string;\n",
    "@types/node/package.json": PACKAGE("@types/node", { types: "index.d.ts" }),
    "@types/node/index.d.ts": "export {};\n",
  });
  return { root, sdkEntry: join(modules, "@earendil-works", "pi-coding-agent", "dist", "index.js") };
}

/** A managed install as Pi's installer lays it out: <home>/.pi/agent/{bin/pi,install/current-version,install/releases/<v>}. */
export function fakeManagedInstall(home, version = "9.9.9") {
  const agent = join(home, ".pi", "agent");
  const host = fakeHost(join(agent, "install", "releases", version));
  writeFiles(agent, { "install/current-version": `${version}\n`, "bin/pi": "#!/bin/sh\nexit 0\n" });
  chmodSync(join(agent, "bin", "pi"), 0o755);
  return { agent, launcher: join(agent, "bin", "pi"), ...host };
}

export function linkLauncher(binDir, launcher) {
  mkdirSync(binDir, { recursive: true });
  symlinkSync(launcher, join(binDir, "pi"));
  return binDir;
}

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function initRepo(dir) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
}

export function commitAll(dir, message = "fixture") {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}
