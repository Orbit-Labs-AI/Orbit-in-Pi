import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AgyData, callOf, ownTool, speaks } from "../Pi/pi-antigravity/test/support/agy-data.mjs";
import { press } from "../Pi/pi-rich-content/test/support/replies.mjs";
import { textOf } from "../scripts/pi/testkit/model.mjs";
import { until } from "../scripts/pi/testkit/wait.mjs";

/** A working day with all seven plugins in the real Pi: node scripts/pi/figures/screenshot.mjs . */

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const PLUGINS = JSON.parse(readFileSync(here("../package.json"), "utf8")).pi.extensions;
const shell = (path) => `'${path.replaceAll("'", "'\\''")}'`;

const ASKED = "做一个页面，让我拖动北区的增长率";
const TRANSLATED = "Make a page where I can drag the growth of North.";
const ANSWER = String.raw`North grew by 19.8 percent a quarter:

$$g = \sqrt[3]{\frac{R_{Q4}}{R_{Q1}}} - 1 = \sqrt[3]{\frac{7.4}{4.3}} - 1 \approx 0.198$$

At that pace it passes 10 million in Q2 2027.`;
const PAGE = { title: "Where North is heading", html: readFileSync(here("samples/growth.html"), "utf8") };

/** The last model here is the second account of a provider, which Pi Models has added. */
function respond({ messages }) {
  if (textOf(messages.at(-1)).includes(ASKED)) return TRANSLATED;
  const calls = messages.flatMap(({ tool_calls = [] }) => tool_calls.map((call) => call.function.name));
  if (!messages.some((message) => textOf(message) === TRANSLATED)) {
    if (calls.length) return "It runs in the background, at http://localhost:5173/.";
    return { tool: "task_start", args: { name: "dev-server", command: "npm run dev" } };
  }
  if (!calls.includes("artifact")) return [{ wait: 300 }, { tool: "artifact", args: PAGE }];
  const usage = { prompt_tokens: 18_600, completion_tokens: 210, total_tokens: 18_810 };
  return [
    { wait: 380 },
    { text: ANSWER, pace: 160 },
    { usage: { ...usage, prompt_tokens_details: { cached_tokens: 16_900 } } },
  ];
}

const FOUND = "One figure is wrong: West led in Q2, not North.";
const worker = (conversation_id) => ({
  conversation_id,
  role: "worker",
  phase: "RUNNING",
  model: "gemini-4-neon-high",
});
const SWARM = {
  database: true,
  prompts: [
    {
      match: "/swarm",
      swarm: { figures: worker("f") },
      swarmTitle: "Annual report",
      updates: [
        {
          sessionUpdate: "tool_call",
          toolCallId: "s1",
          status: "completed",
          name: "swarm",
          rawInput: { action: "create", title: "Annual report" },
        },
        { text: FOUND, delayMs: 6_000 },
      ],
    },
  ],
};

/** Where the page has its last sentence, and nothing, as columns and rows of the terminal. */
const PLACES = { sentence: [84, 28], empty: [100, 40] };

/** Chooses a model; the first Enter takes the completion. */
async function choose(ui, model) {
  ui.send(`/model ${model}`);
  ui.key("Enter");
  await ui.see(`Model: ${model.split("/")[1]}`);
}

async function swarm(ui, pi) {
  const data = new AgyData(join(pi.agentDir, "pi-antigravity/accounts/antigravity-1/.gemini/antigravity-cli"));
  ui.send("/agy swarm check every figure of the annual report");
  const root = await until(() => data.swarms()[0], "the Swarm's folder");
  // The board counts whole seconds, and what is older than the prompt would belong to another Swarm.
  const soon = () => Date.now() + 1_000;
  const read = (path) => ownTool(callOf("read_file", { Path: path }));
  data.post(root, {
    agent: "coordinator",
    kind: "brief",
    text: "@figures Compare the report with revenue.xlsx.",
    at: soon(),
  });
  data.write("f", read("/work/annual-report.docx"), read("/work/revenue.xlsx"), speaks("", []));
  data.post(root, { agent: "figures", text: "@coordinator **West led in Q2**: 5.4 million against 5.1.", at: soon() });
  await ui.see("5.4 million against 5.1", "the message of the agent, before the coordinator sums up");
  await ui.see("West led in Q2, not North.");
}

export default [
  {
    name: "screen",
    title: "pi",
    folder: "harbor",
    columns: 126,
    rows: 48,
    sandbox: {
      tools: [],
      extensions: PLUGINS.map((path) => here(`../${path}`)),
      settings: { defaultTools: ["+task_start"], defaultProjectTrust: "always" },
      programs: {
        agy: `#!/bin/sh\nexec ${shell(process.execPath)} ${shell(here("../Pi/pi-antigravity/test/support/agy-program.mjs"))} "$(dirname "$0")/scenario.json" "$@"\n`,
        npm: "#!/bin/sh\nprintf 'ready at http://localhost:5173/\\n'\nsleep 90\n",
        // Pi Notify would show a real notification through it.
        python3: '#!/bin/sh\nprintf "%s\\n" "$@" >"$PI_CODING_AGENT_DIR/notice"\n',
      },
      files: {
        "auth.json": {
          "antigravity-1": { type: "oauth", access: "synthetic", refresh: "r", expires: Date.now() + 3_600_000 },
          deepseek: { type: "api_key", key: "synthetic-1" },
          "deepseek-api-2": { type: "api_key", key: "synthetic-2" },
        },
        "pi-antigravity/config.json": {
          schema: 1,
          agy: { update: false },
          rex: { swarmPane: false },
          quota: { track: false },
          accounts: { list: [{ id: "antigravity-1", label: "Personal" }] },
        },
        "pi-models/config.json": {
          accounts: { channels: [{ id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "API key 2" }] },
        },
        "translator.json": {},
        // The card in the chat would show the page a second time.
        "pi-rich-content/config.json": { artifacts: { picture: false } },
      },
    },
    prepare(_cwd, pi) {
      const models = join(pi.agentDir, "models.json");
      const { providers } = JSON.parse(readFileSync(models, "utf8"));
      const { baseUrl } = pi.model.provider;
      writeFileSync(models, JSON.stringify({ providers: { ...providers, "deepseek-api-2": { baseUrl } } }));
      writeFileSync(join(pi.bin, "scenario.json"), JSON.stringify({ ...SWARM, log: join(pi.bin, "requests.jsonl") }));
      writeFileSync(join(pi.bin, "requests.jsonl"), "");
      pi.env.TRANSLATOR_CONFIG = join(pi.agentDir, "translator.json");
    },
    respond,
    notice(pi) {
      const lines = readFileSync(join(pi.agentDir, "notice"), "utf8").trim().split("\n");
      return { title: lines.find((line) => line.startsWith("--title=")).slice("--title=".length), body: lines.at(-1) };
    },
    async act(ui, _cwd, pi) {
      ui.send("Start the dev server.");
      await ui.see(/localhost:5173[^]*● dev-server/);
      await choose(ui, "antigravity-1/gemini-4-neon");
      await swarm(ui, pi);
      await choose(ui, "deepseek-api-2/deepseek-flash");
      ui.send(ASKED);
      await ui.see(/passes 10 million in\s+Q2 2027\./);
      await until(() => existsSync(join(pi.agentDir, "notice")), "the notification");
      await delay(1_500);
      ui.click(...PLACES.empty);
      press(ui, "select");
      await ui.see(/Esc (?:ends selection|done)/, "the mode for blocks");
      ui.click(...PLACES.sentence);
      await delay(400);
      press(ui, "reply");
      await delay(400);
      ui.type("Start at 10 percent.");
      ui.key("Enter");
      await ui.see("[Reply #1]");
      ui.clickOn("Done  ");
      await delay(400);
    },
  },
];
