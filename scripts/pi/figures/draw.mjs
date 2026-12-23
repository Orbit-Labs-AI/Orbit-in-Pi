#!/usr/bin/env node
/**
 * Draws or checks documentation figures for an Orbit tool.
 * Usage:
 *   node scripts/pi/figures/draw.mjs <tool-dir-or-name> [--check]
 *   node scripts/pi/figures/draw.mjs --all [--check]
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain, print, printError, runMain } from "../cli.mjs";
import { photograph } from "./chrome.mjs";
import { renderAll } from "./render.mjs";

const DRAWING = /\.(?:en|zh-CN)\.(?:light|dark)\.svg$/;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/** Resolves a path or short tool name (e.g. "pi-rich-content" or "Pi/pi-rich-content") to its folder. */
function resolveToolDir(arg, root = REPO_ROOT) {
  if (!arg) return resolve(".");
  const direct = resolve(arg);
  if (existsSync(join(direct, "package.json"))) return direct;
  for (const category of ["Pi", "MCP"]) {
    const candidate = join(root, category, arg);
    if (existsSync(join(candidate, "package.json"))) return candidate;
  }
  throw new Error(`Cannot find tool "${arg}". Pass a tool path (e.g. Pi/pi-rich-content) or tool name.`);
}

/** The repository itself and every tool in Pi/ that describes figures in docs/figures.mjs. */
function toolsWithFigures(root = REPO_ROOT) {
  const found = existsSync(join(root, "docs", "figures.mjs")) ? [root] : [];
  for (const category of ["Pi", "MCP"]) {
    const base = join(root, category);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(base, entry.name);
      if (existsSync(join(dir, "docs", "figures.mjs"))) found.push(dir);
    }
  }
  return found.sort();
}

async function loadFigures(toolDir) {
  const descriptionPath = join(toolDir, "docs", "figures.mjs");
  if (!existsSync(descriptionPath)) {
    throw new Error(`${descriptionPath} does not exist.`);
  }
  // The query lets one process load the file again after it changed.
  return import(`${pathToFileURL(descriptionPath).href}?${randomUUID()}`);
}

/** Generates all SVGs described by <tool>/docs/figures.mjs into <tool>/assets/. */
export async function drawFigures(toolDir) {
  const resolved = resolve(toolDir);
  const tool = basename(resolved);
  const mod = await loadFigures(resolved);
  const outputs = renderAll(mod, { tool });
  const assetsDir = join(resolved, "assets");
  mkdirSync(assetsDir, { recursive: true });
  const written = [];
  for (const { filename, preview, size, svg } of outputs) {
    const outPath = join(assetsDir, filename);
    writeFileSync(outPath, svg, "utf8");
    written.push(outPath);
    // Pi's gallery takes no SVG.
    if (preview) photograph(`<body style="margin:0">${svg}</body>`, join(assetsDir, "preview.png"), size);
  }
  return { tool, written, outputs };
}

/** Every drawing is there and is what docs/figures.mjs draws now, and none is left that it no longer draws. */
export async function checkFigures(toolDir) {
  const resolved = resolve(toolDir);
  const tool = basename(resolved);
  const drawn = new Map(renderAll(await loadFigures(resolved), { tool }).map(({ filename, svg }) => [filename, svg]));
  const assets = join(resolved, "assets");
  const kept = existsSync(assets) ? readdirSync(assets).filter((name) => DRAWING.test(name)) : [];
  const stale = [...drawn].filter(
    ([name, svg]) => !kept.includes(name) || readFileSync(join(assets, name), "utf8") !== svg,
  );
  return {
    tool,
    count: drawn.size,
    problems: [
      ...stale.map(
        ([name]) => `assets/${name} is not what docs/figures.mjs draws: node scripts/pi/figures/draw.mjs ${tool}`,
      ),
      ...kept
        .filter((name) => !drawn.has(name))
        .map((name) => `assets/${name} is a drawing docs/figures.mjs no longer has.`),
    ],
  };
}

if (isMain(import.meta.url)) {
  await runMain(async (argv) => {
    const check = argv.includes("--check");
    const all = argv.includes("--all");
    const positional = argv.find((arg) => !arg.startsWith("--"));
    const dirs = all || positional === "all" ? toolsWithFigures() : [resolveToolDir(positional)];
    if (!dirs.length) {
      print("No tools have docs/figures.mjs yet.");
      return 0;
    }
    let failed = false;
    for (const dir of dirs) {
      if (check) {
        const result = await checkFigures(dir);
        if (result.problems.length) {
          failed = true;
          for (const problem of result.problems) printError(`${result.tool}: ${problem}`);
        } else {
          print(`${result.tool}: ${result.count} figures up to date.`);
        }
      } else {
        const result = await drawFigures(dir);
        print(`${result.tool}: drew ${result.written.length} figures into assets/.`);
      }
    }
    return failed ? 1 : 0;
  });
}
