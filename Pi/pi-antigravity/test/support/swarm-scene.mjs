import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { AgyData, callOf, ownTool, RUNNING, speaks } from "./agy-data.mjs";

const ACCOUNT = "antigravity-1";
const PROGRAM = fileURLToPath(new URL("./agy-program.mjs", import.meta.url));
/** AGY's part is played by the program of the tests, from a script beside it. */
const AGY = `#!/bin/sh
exec '${process.execPath}' '${PROGRAM}' "$(dirname "$0")/scenario.json" "$@"
`;

const REPLY =
  "Two places drop a token, and the parser agent is correcting the first. I am waiting for the tests before I sum up.";

const swarm = (id, status, rawInput) => ({
  sessionUpdate: "tool_call",
  toolCallId: id,
  status,
  name: "swarm",
  rawInput,
});

export const worker = (conversation_id, extra = {}) => ({
  conversation_id,
  role: "worker",
  phase: "RUNNING",
  model: "gemini-4-neon-high",
  ...extra,
});

export const read = (path) => callOf("read_file", { Path: path });
const command = (line) => callOf("run_command", { CommandLine: line });

/** A Swarm in the middle of its work: `members` by name, and what happened before the picture is taken. */
export function swarmScene({ members, play, columns, rows, ...scene }) {
  return {
    folder: "harbor",
    columns,
    rows,
    maxMs: 4000,
    sandbox: {
      programs: { agy: AGY },
      files: {
        "auth.json": {
          [ACCOUNT]: { type: "oauth", access: "synthetic", refresh: "r", expires: Date.now() + 3_600_000 },
        },
        "pi-antigravity/config.json": {
          schema: 1,
          agy: { update: false },
          rex: { swarmPane: false },
          accounts: { list: [{ id: ACCOUNT, label: "Personal" }] },
        },
      },
    },
    prepare(_cwd, pi) {
      const updates = [swarm("s1", "completed", { action: "create", title: "Dropped tokens" }), { text: REPLY }];
      const prompts = [{ match: "/swarm", swarm: members, swarmTitle: "Dropped tokens", updates, hold: true }];
      const scenario = { database: true, scene: 1, log: join(pi.bin, "requests.jsonl"), prompts };
      writeFileSync(join(pi.bin, "scenario.json"), JSON.stringify(scenario));
      writeFileSync(scenario.log, "");
    },
    async act(ui, _cwd, pi) {
      const data = new AgyData(join(pi.agentDir, "pi-antigravity", "accounts", ACCOUNT, ".gemini", "antigravity-cli"));
      ui.send(`/model ${ACCOUNT}/gemini-4-neon`);
      // The first Enter takes the completion.
      ui.key("Enter");
      await ui.see("Model: gemini-4-neon", "the model of AGY", 8_000);
      ui.send("/agy swarm find the places that drop a token, and correct them");
      await ui.see(REPLY.slice(0, 20), "the reply", 10_000);
      const root = await until(() => data.swarms()[0], "the Swarm's folder");
      await play({ data, root, ui });
    },
    ...scene,
  };
}

/** Told in the order of these seconds, all of them just now: what is older than the prompt is another Swarm's. */
export const at = (seconds) => Date.now() + seconds;

const MEMBERS = { parser: worker("p"), research: worker("h"), tests: worker("t") };

export function talk({ data, root }) {
  const looks = [read("/work/src/parser.ts"), read("/work/src/lexer.ts"), callOf("grep", { query: "dropToken" })];
  data.post(
    root,
    {
      agent: "coordinator",
      kind: "brief",
      at: at(5),
      text: "@parser Find every place in src/ that drops a token, and correct the first.",
    },
    { agent: "coordinator", kind: "brief", at: at(6), text: "@research Say what changed in the queue since November." },
  );
  data.write("p", speaks("", looks, { at: at(20) }), ...looks.map((call, i) => ownTool(call, { at: at(30 + i) })));
  data.write("h", ownTool(read("/work/src/queue.ts"), { at: at(40) }));
  data.post(
    root,
    {
      agent: "research",
      at: at(90),
      text: "@parser `flush()` writes in batches since November, so two tokens of one batch stay together. Leave `queue.ts` as it is.",
    },
    {
      agent: "parser",
      at: at(140),
      text: "@coordinator **Two places** drop a token:\n\n1. `parser.ts:214`: an unclosed string swallows the line break after it.\n2. `lexer.ts:96`: a comment before a closing brace is lost.\n\nI correct the first one now.",
    },
  );
}

/** What each does at the moment of the picture. */
export function work({ data }) {
  data.write("p", ownTool(callOf("edit_file", { Path: "/work/src/parser.ts" }), { status: RUNNING }));
  data.write("h", speaks("", [], { at: at(200) }));
  data.write("t", ownTool(command("npm test -- parser"), { status: RUNNING }));
}

export const swarmChat = swarmScene({
  name: "swarm",
  title: "pi · /agy swarm",
  columns: 110,
  rows: 38,
  members: MEMBERS,
  async play({ data, root, ui }) {
    talk({ data, root });
    work({ data });
    await ui.see(/tests run_command/, "what each agent does", 8_000);
  },
});
