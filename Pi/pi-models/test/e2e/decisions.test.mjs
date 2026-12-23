import assert from "node:assert/strict";
import test from "node:test";
import { apiKey } from "../support/accounts.mjs";
import { decisionsServer, REPLY } from "../support/decisions.mjs";
import { REAL_PI, startPi } from "../support/sandbox.mjs";

/** As the README tells people to use it. */
const SCRIPT = `
const model = await models.getModelOfType("classifier", "google-decisions", "gemini-decision-1");
const ask = () => models.classify(model, {
  state: { message: "The build passed." },
  questions: { ok: { type: "bool", instructions: "Does it report success?", criteria: { true: "Yes", false: "No" } } },
});
const results = [await ask(), await ask()];
return results.map(({ answers, usage }) => \`\${answers.ok.probability} for \${usage.input} tokens\`).join(", ");`;

test(
  "a script asks Gemini Decision 1: a key at its limit yields to the next, and rests for the next request",
  REAL_PI,
  async (t) => {
    const google = await decisionsServer(t, (key) =>
      key === "key-1" ? { status: 429, body: { error: { message: "Quota exceeded" } } } : { body: REPLY },
    );
    const pi = await startPi(t, {
      auth: { "google-api-1": apiKey("key-1"), "google-api-2": apiKey("key-2") },
      providers: { "google-decisions": { baseUrl: google.baseUrl } },
      extensions: ["builtin:codemode"],
      settings: { defaultTools: ["+codemode"] },
      respond: (_request, number) => (number === 1 ? { tool: "codemode", args: { code: SCRIPT } } : "Decided."),
    });
    const { stdout } = await pi.run(["-p", "Did the build pass?"]);
    assert.equal(stdout.trim(), "Decided.");
    const { content } = pi.model.requests[1].messages.findLast(({ role }) => role === "tool");
    assert.match(JSON.stringify(content), /0\.95 for 200 tokens, 0\.95 for 200 tokens/);
    assert.deepEqual(
      google.requests.map(({ key }) => key),
      ["key-1", "key-2", "key-2"],
    );
  },
);
