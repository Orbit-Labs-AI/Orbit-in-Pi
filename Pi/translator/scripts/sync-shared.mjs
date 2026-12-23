#!/usr/bin/env node
// Claude Mods only allow relative imports inside the plugin directory. Ship exact
// generated copies of host-neutral modules, never separate implementations.
import { readFileSync, writeFileSync } from "node:fs";

const COPIES = [
  ["literals.mjs", "literals.js"],
  ["features.mjs", "features.js"],
  ["recall.mjs", "recall.js"],
];
if (process.argv.slice(2).some((arg) => arg !== "--check")) throw new Error("Usage: sync-shared.mjs [--check]");
for (const [from, to] of COPIES) {
  const source = new URL(`../shared/${from}`, import.meta.url);
  const target = new URL(`../claude-code/hooks/${to}`, import.meta.url);
  const expected =
    `// Generated from shared/${from}; run npm run sync:shared. Do not edit.\n` + readFileSync(source, "utf8");
  if (!process.argv.includes("--check")) writeFileSync(target, expected);
  else if (readFileSync(target, "utf8") !== expected)
    throw new Error(`Claude copy of shared/${from} is stale; run npm run sync:shared`);
}
