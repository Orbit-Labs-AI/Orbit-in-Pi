import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Whether a module runs as the command rather than being imported. */
export function isMain(metaUrl) {
  return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(metaUrl);
}

export function print(text) {
  process.stdout.write(`${text}\n`);
}

export function printError(text) {
  process.stderr.write(`${text}\n`);
}

/** The tool a command is about: its first argument that is not a flag, or the current directory. */
export function toolArgument(argv) {
  const folder = resolve(argv.find((arg) => !arg.startsWith("--")) ?? ".");
  if (!existsSync(join(folder, "package.json"))) throw new Error(`${folder} is no tool: it has no package.json.`);
  return folder;
}

/** Run a command's main function and turn a thrown error into a message and exit code 2. */
export async function runMain(main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    printError(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
