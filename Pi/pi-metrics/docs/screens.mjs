import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { textOf } from "../../../scripts/pi/testkit/model.mjs";
import { packedTool } from "../../../scripts/pi/testkit/packed.mjs";
import { piProgram } from "../../../scripts/pi/testkit/sandbox.mjs";

/** Real Pi screenshots for the README: node scripts/pi/figures/screenshot.mjs Pi/pi-metrics */

const CACHE = `export function systemPrompt(tools: Tool[]): string {
  const names = tools.map((tool) => tool.name).sort(byLastUse);
  return [RULES, \`Now: \${new Date().toISOString()}\`, ...names].join("\\n");
}
`;
const NPM =
  "#!/bin/sh\nsleep 1.2\nprintf '✔ cache keeps its prefix (3ms)\\n✔ tools are sorted once (1ms)\\n42 passed, 0 failed\\n'\n";
const REVIEW = 'pi -p "Does anything else in src/ change from turn to turn?"';

/** How many tokens a request read, how many of them came from the cache, and how many it wrote. */
const usage = (prompt_tokens, cached_tokens, completion_tokens) => ({
  usage: {
    prompt_tokens,
    completion_tokens,
    total_tokens: prompt_tokens + completion_tokens,
    prompt_tokens_details: { cached_tokens },
  },
});
const says = (lines, pace) => ({ text: lines.join("\n"), pace });

/** The answers of the main session, one for each request. */
const ANSWERS = [
  [
    { wait: 520 },
    says(["I look at how the prompt is built.\n", "It has to be the same on every turn.\n"], 420),
    { tool: "read", args: { path: "src/cache.ts" } },
    usage(18_200, 13_900, 96),
  ],
  [
    { wait: 340 },
    says(
      [
        "Two things in `src/cache.ts` change on every turn:",
        "- the tools are sorted by when they were last used",
        "- the time stands inside the system prompt",
        "Move the time into the message to keep the prefix warm.",
      ],
      450,
    ),
    usage(18_900, 18_200, 240),
  ],
  [
    { wait: 360 },
    says(["I sort the tools once and take the time out.\n", "Then I run the tests and ask for a review.\n"], 430),
    {
      tool: "edit",
      args: {
        path: "src/cache.ts",
        edits: [
          { oldText: ".sort(byLastUse)", newText: ".sort()" },
          { oldText: ", `Now: ${new Date().toISOString()}`", newText: "" },
        ],
      },
    },
    usage(19_600, 19_000, 168),
  ],
  [
    { wait: 310 },
    says(["Now the tests.\n", "They take a second.\n"], 420),
    { tool: "bash", args: { command: "npm test" } },
    usage(20_000, 19_700, 92),
  ],
  [
    { wait: 330 },
    says(["All of them pass.\n", "The review comes next.\n"], 420),
    { tool: "bash", args: { command: REVIEW } },
    usage(20_200, 20_000, 94),
  ],
  [
    { wait: 350 },
    says(
      [
        "Done, and the prefix stays the same now:",
        "- the tools are sorted once, when Pi starts",
        "- the time goes with your message",
        "- 42 tests pass, and the review found nothing else",
      ],
      480,
    ),
    usage(20_500, 20_200, 230),
  ],
];
const REVIEWED = [
  { wait: 410 },
  says(
    [
      "Nothing else in `src/` depends on the turn.",
      "The model and the tools are fixed when Pi starts.",
      "I checked every caller of `systemPrompt`.",
    ],
    460,
  ),
  usage(6_100, 0, 186),
];

const session = {
  folder: "harbor",
  stillMs: 500,
  sandbox: {
    settings: { defaultProvider: "anthropic", defaultModel: "claude-opus-5-6", defaultProjectTrust: "always" },
    programs: { npm: NPM, pi: `#!/bin/sh\nexec '${process.execPath}' '${piProgram()}' --offline --no-mcp "$@"\n` },
  },
  model: {
    reasoning: true,
    maxTokens: 128_000,
    cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
  prepare(cwd, pi) {
    mkdirSync(join(cwd, "src"));
    writeFileSync(join(cwd, "src", "cache.ts"), CACHE);
    // The review is a Pi of its own, which loads the plugin from its settings.
    const settings = join(pi.agentDir, "settings.json");
    writeFileSync(
      settings,
      JSON.stringify({ ...pi.settings, packages: [packedTool(fileURLToPath(new URL("..", import.meta.url)))] }),
    );
  },
  respond({ messages }) {
    if (textOf(messages.findLast(({ role }) => role === "user")).startsWith("Does anything else")) return REVIEWED;
    return ANSWERS[messages.filter(({ role }) => role === "assistant").length];
  },
};

async function work(ui) {
  ui.send("Why did our prompt cache hit rate drop?");
  await ui.see(/prefix\s+warm/);
  ui.send("Correct it, run the tests and have it reviewed.");
  await ui.see((view) => view.replace(/\s+/g, " ").includes("the review found nothing else"), "the last answer");
}

/** Opens a tab of the dashboard over Pi, and there what the cursor is on. */
const tab = (number, shows, opened) => async (ui) => {
  await work(ui);
  ui.send("/metrics pane open");
  await ui.see("Overview");
  ui.type(String(number));
  await ui.see(shows);
  if (!opened) return;
  ui.key("Enter");
  await ui.see(opened);
};

export default [
  { name: "screen", title: "pi · /metrics pane", columns: 118, rows: 34, ...session, act: tab(1, "Context left") },
  {
    name: "phone",
    columns: 40,
    rows: 34,
    ...session,
    screens: [
      { title: "Overview", act: tab(1, "Context left") },
      { title: "Trajectory", act: tab(5, "Per step") },
      { title: "Inspector", act: tab(4, "turns, context", "Esc") },
    ],
  },
];
