import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { swarmChat } from "../test/support/swarm-scene.mjs";

/** Real Pi screenshots for the README: node scripts/pi/figures/screenshot.mjs Pi/pi-antigravity */

const PROGRAM = new URL("../test/support/agy-program.mjs", import.meta.url);
const HOUR = 3_600_000;

/** What is left of both limits, in the groups AGY has, by account. */
const LEFT = {
  "antigravity-1": { "Gemini Models": [0.782, 0.895], "Claude and GPT models": [0.64, 0.914] },
  "antigravity-2": { "Gemini Models": [0.964, 0.981], "Claude and GPT models": [1, 0.992] },
};
const usageOf = (account) => ({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: Object.entries(LEFT[account]).map(([name, [five, week]]) => ({
        name,
        buckets: [
          ["Five Hour Limit Remaining", "5h", five, 3 * HOUR],
          ["Weekly Limit Remaining", "weekly", week, 96 * HOUR],
        ].map(([label, window, remaining_fraction, ahead]) => ({
          name: label,
          window,
          remaining_fraction,
          reset_time: new Date(Date.now() + ahead).toISOString(),
        })),
      })),
    },
  },
});
const USAGE = Object.fromEntries(Object.keys(LEFT).map((account) => [account, usageOf(account)]));

/** Tells the quota of the account it runs for; everything else is up to the program of the tests. */
const AGY = `#!/usr/bin/env node
const [, , ...args] = process.argv;
const account = /antigravity-\\d+/.exec(process.env.HOME ?? "")?.[0] ?? "antigravity-1";
if (args[0] === "usage") console.log(JSON.stringify(${JSON.stringify(USAGE)}[account]));
else {
  process.argv = [process.argv[0], "agy", __dirname + "/scenario.json", ...args];
  import(${JSON.stringify(PROGRAM.href)});
}
`;

const ANSWER = "`lexer.ts:96` skips to the brace before it has stored the comment. Store the comment first, then skip.";

const signIn = (access) => ({ type: "oauth", access, refresh: "r", expires: Date.now() + HOUR });

export default [
  swarmChat,
  {
    name: "screen",
    title: "pi · /agy usage all",
    folder: "harbor",
    columns: 110,
    rows: 32,
    sandbox: {
      programs: { agy: AGY },
      files: {
        "auth.json": { "antigravity-1": signIn("synthetic-1"), "antigravity-2": signIn("synthetic-2") },
        "pi-antigravity/config.json": {
          schema: 1,
          agy: { update: false },
          accounts: {
            list: [
              { id: "antigravity-1", label: "Personal" },
              { id: "antigravity-2", label: "Work" },
            ],
          },
        },
      },
    },
    prepare(_cwd, pi) {
      const scenario = { log: join(pi.bin, "requests.jsonl"), prompts: [{ updates: [{ text: ANSWER }] }] };
      writeFileSync(join(pi.bin, "scenario.json"), JSON.stringify(scenario));
      writeFileSync(scenario.log, "");
    },
    async act(ui) {
      ui.send("/model antigravity-1/gemini-4-neon");
      // The first Enter takes the completion.
      ui.key("Enter");
      await ui.see("Model: gemini-4-neon");
      ui.send("Why does the lexer lose a comment before a closing brace?");
      await ui.see("then skip.");
      ui.send("/agy usage all");
      await ui.see(/antigravity-2 · Work[^]*99\.2/);
    },
  },
];
