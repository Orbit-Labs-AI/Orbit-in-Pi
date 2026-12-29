import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";

const entry = fileURLToPath(new URL("../../pi/index.ts", import.meta.url));
const systemOf = ({ messages }) => JSON.stringify(messages[0]);

/** What a request to the local model is for: the main conversation, or one of Translator's two directions. */
export const purpose = (request) =>
  systemOf(request).includes("prompt translator")
    ? "input"
    : systemOf(request).includes("response translator")
      ? "output"
      : "main";
export const lastText = ({ messages }) => textOf(messages.at(-1));

/**
 * The real Pi with Translator and a model on this machine. `respond` gets the request, its purpose and how many of that
 * purpose came before it; without an answer from it, 请检查 becomes "Please check", an answer Chinese and the rest "Done.".
 */
export async function translatorSandbox(t, { config = {}, respond = () => undefined, extensions = [], ...options } = {}) {
  const seen = { input: 0, output: 0, main: 0 };
  const pi = await PiSandbox.create(t, {
    ...options,
    extensions: [entry, ...extensions],
    respond: async (request) => {
      const direction = purpose(request);
      const own = await respond(request, direction, seen[direction]++);
      if (own !== undefined) return own;
      return { input: lastText(request).replace("请检查", "Please check"), output: "译文。", main: "Done." }[direction];
    },
  });
  pi.env.TRANSLATOR_CONFIG = join(pi.root, "translator.json");
  writeFileSync(pi.env.TRANSLATOR_CONFIG, JSON.stringify({ cacheEnabled: false, ...config }));
  return pi;
}

/** A one-shot run with its exit code, whether it succeeded or not. */
export async function run(pi, args, options) {
  try {
    return { code: 0, ...(await pi.run(args, options)) };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}
