import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";

export const TOOL = fileURLToPath(new URL("../..", import.meta.url));

/** Every end-to-end test starts the real pi, most of them in a terminal. */
export const REAL_PI = { skip: !TERMINAL_PLATFORM && "terminal checks need macOS or Linux", timeout: 60_000 };

/** The real pi with this package as npm installs it, and with these slots in auth.json and providers in models.json. */
export async function startPi(t, { auth = {}, providers = {}, files, ...options } = {}) {
  const pi = await PiSandbox.create(t, { tools: [TOOL], ...options, files: { "auth.json": auth, ...files } });
  const models = readJson(join(pi.agentDir, "models.json"));
  writeFiles(pi.agentDir, { "models.json": { providers: { ...models.providers, ...providers } } });
  return Object.assign(pi, {
    read: (name) => readJson(join(pi.agentDir, name)),
    write: (more) => writeFiles(pi.agentDir, more),
  });
}
