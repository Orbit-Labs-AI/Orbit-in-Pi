import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Exec } from "../kit/rex/client.ts";

/** Rex can start it again only when the user trusts this exact path. */
export const PANE_PROGRAM = fileURLToPath(new URL("./pi-viewer.mjs", import.meta.url));

/** A pane survives /reload, but Pi's extension-bound exec callback does not. */
export const exec: Exec = async (program, args, options) => {
  const { stdout, stderr } = await promisify(execFile)(program, args, { timeout: options?.timeout });
  return { stdout, stderr, code: 0, killed: false, truncated: false };
};
