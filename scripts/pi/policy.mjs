#!/usr/bin/env node
import { basename, resolve } from "node:path";
import { isMain, print, runMain, toolArgument } from "./cli.mjs";
import { architecture, cycleFree, deadExports } from "./rules/architecture.mjs";
import { bundle } from "./rules/bundle.mjs";
import { docs } from "./rules/docs.mjs";
import { identity, kit, layout, naming, packageFiles, scripts } from "./rules/package.mjs";
import { names, promptCache, size } from "./rules/source.mjs";
import { tests } from "./rules/tests.mjs";
import { Tool } from "./rules/tool.mjs";

const KIT = "kit";
const RULES = {
  naming,
  scripts,
  packageFiles,
  layout,
  kit,
  identity,
  architecture,
  deadExports,
  names,
  promptCache,
  size,
  docs,
  tests,
};

const OF_THE_KIT = [promptCache, size, cycleFree, deadExports, tests];
/** A package that is not built on the shared core, such as Translator, has a structure and tests of its own. */
const OF_A_GUEST = [promptCache, size, docs];

/** Every rule of the repository a tool breaks, as { rule, file, line?, message }. */
export function checkTool(toolDir) {
  const tool = new Tool(resolve(toolDir));
  if (tool.has("Pi/kit")) return bundle(tool.folder, tool.manifest).problems;
  const rules = tool.name === KIT ? OF_THE_KIT : tool.isPlugin ? Object.values(RULES) : OF_A_GUEST;
  const violations = rules.flatMap((rule) => rule(tool));
  if (tool.isPlugin && tool.has("../../package.json")) violations.push(...bundle(tool.path("../..")).problems);
  return violations;
}

export function formatViolations(violations) {
  return violations
    .map(({ rule, file, line, message }) => `${rule.padEnd(20)} ${file}${line ? `:${line}` : ""}  ${message}`)
    .join("\n");
}

if (isMain(import.meta.url)) {
  await runMain((argv) => {
    const toolDir = toolArgument(argv);
    const violations = checkTool(toolDir);
    if (argv.includes("--json")) print(JSON.stringify(violations, null, 2));
    else print(violations.length ? formatViolations(violations) : `${basename(toolDir)}: every rule holds.`);
    return violations.length ? 1 : 0;
  });
}
