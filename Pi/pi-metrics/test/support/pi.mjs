import { fileURLToPath } from "node:url";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";

export const PLUGIN = fileURLToPath(new URL("../..", import.meta.url));
export const e2e = { skip: !TERMINAL_PLATFORM && "terminal checks need macOS or Linux", timeout: 60_000 };

/** 24 tokens of output, 16 of them thoughts, for a prompt of which 600 of 1,000 tokens came from the cache. */
export const USAGE = {
  prompt_tokens: 1000,
  completion_tokens: 24,
  total_tokens: 1024,
  prompt_tokens_details: { cached_tokens: 600 },
  completion_tokens_details: { reasoning_tokens: 16 },
};

/** A reply that thinks at once, and then writes a few words every 100 ms. */
export const answer = (pieces = 6, { before = 300, usage = USAGE } = {}) => [
  { wait: before },
  { thinking: "A hidden thought." },
  { wait: 200 },
  ...Array.from({ length: pieces }, () => ({ text: "Some words. ", pace: 100 })),
  { usage },
];

/** The real Pi with this package as npm installs it, and a model that costs something. */
export async function piWithMetrics(t, { config, files = {}, ...options } = {}) {
  const pi = await PiSandbox.create(t, {
    tools: [PLUGIN],
    respond: () => answer(),
    model: { reasoning: true, cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1 } },
    files: { ...(config ? { "pi-metrics/config.json": { schema: 1, ...config } } : {}), ...files },
    ...options,
  });
  return Object.assign(pi, {
    packages: [packedTool(PLUGIN)],
    /** The data of the session entries of one type; by default the records of its requests. */
    saved: (session, type = "orbit.pi-metrics.v3") =>
      pi.session(session).flatMap((entry) => (entry.customType === type ? [entry.data] : [])),
  });
}

/** The three rows of the footer begin with these two. */
export const hasFooter = (screen) => /^\s*◷ TTFT/m.test(screen) && /^\s*◫ CTX/m.test(screen);
