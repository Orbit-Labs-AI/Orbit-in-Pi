#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, print, runMain } from "./cli.mjs";
import { host } from "./host.mjs";
import { sandboxEnvironment } from "./testkit/sandbox.mjs";

const RUNS = 7;

export function startupTime(toolDir, runs = RUNS) {
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("Expected a positive number of runs.");
  const root = mkdtempSync(join(tmpdir(), "orbit-startup-"));
  try {
    const env = sandboxEnvironment(root, { PI_SDK_PATH: host().sdkEntry });
    const args = [
      `--import=${new URL("./register.mjs", import.meta.url).href}`,
      fileURLToPath(new URL("./testkit/startup.mjs", import.meta.url)),
      resolve(toolDir, "index.ts"),
    ];
    const once = () => {
      const result = spawnSync(process.execPath, args, {
        env,
        cwd: join(root, "project"),
        encoding: "utf8",
        timeout: 30_000,
        stdio: ["ignore", "ignore", "pipe", "pipe"],
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(result.stderr?.slice(-2000) || "Startup measurement failed.");
      const ms = Number(result.output?.[3]);
      if (!Number.isFinite(ms) || ms <= 0) throw new Error("Invalid startup measurement.");
      return ms;
    };
    once();
    const times = Array.from({ length: runs }, once).sort((a, b) => a - b);
    return times[Math.floor(runs / 2)];
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  await runMain((argv) => {
    for (const tool of argv.length ? argv : ["."])
      print(`${basename(resolve(tool)).padEnd(20)} ${startupTime(resolve(tool)).toFixed(0)} ms`);
    return 0;
  });
}
