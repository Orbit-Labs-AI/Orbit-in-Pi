import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { AgyData } from "./agy-data.mjs";
import { MockAgy } from "./agy.mjs";
import { ACCOUNT, SIGNED_IN } from "./pi.mjs";

/** The options of a `pi` that is on AGY. */
export const ON_AGY = ["--provider", ACCOUNT, "--model", "gemini-4-neon", "-e", "builtin:codemode"];

/** The packed plugin in the real `pi`, with MockAgy behind it. `data` is what AGY stores. */
export async function packed(t, prompts = [], { scenario = {}, ...options } = {}) {
  const agy = new MockAgy(t, { database: true, prompts, ...scenario });
  const pi = await PiSandbox.create(t, {
    tools: [fileURLToPath(new URL("../..", import.meta.url))],
    settings: { defaultTools: ["+codemode"] },
    env: { AGY_BIN: agy.binary },
    files: {
      "pi-antigravity/config.json": { accounts: { list: [{ id: ACCOUNT, label: "Test" }] } },
      "auth.json": { [ACCOUNT]: SIGNED_IN },
    },
    ...options,
  });
  const home = join(pi.agentDir, "pi-antigravity", "accounts", ACCOUNT);
  return { pi, agy, data: new AgyData(join(home, ".gemini", "antigravity-cli")) };
}
