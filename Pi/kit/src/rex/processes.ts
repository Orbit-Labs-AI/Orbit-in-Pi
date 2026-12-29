import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** When a process began, and in which terminal; undefined when nobody can say. */
export async function processInfo(
  pid: number,
): Promise<{ readonly started: number; readonly tty: string } | undefined> {
  // Every ps writes this form the same way, and Date reads it.
  const env = { ...process.env, LC_ALL: "C", TZ: "UTC" };
  try {
    const { stdout } = await promisify(execFile)("ps", ["-o", "tty=,lstart=", "-p", String(pid)], {
      env,
      timeout: 2000,
    });
    const [tty = "", ...started] = stdout.trim().split(/\s+/);
    const at = Date.parse(`${started.join(" ")} UTC`);
    return Number.isNaN(at) ? undefined : { started: at, tty };
  } catch {
    return undefined;
  }
}
