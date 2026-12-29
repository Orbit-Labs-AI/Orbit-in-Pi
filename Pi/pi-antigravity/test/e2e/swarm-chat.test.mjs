import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { callOf, ownTool, speaks } from "../support/agy-data.mjs";
import { callsOwnTool, says } from "../support/agy.mjs";
import { ON_AGY, packed } from "../support/packed.mjs";

const PARSER = { conversation_id: "p", role: "worker", phase: "RUNNING", model: "gemini-4-neon-high" };
const read = callOf("read_file", { Path: "/work/parser.ts" });
const grep = callOf("grep", { query: "dropToken" });
const post = callOf("post_message", { text: "…" });

/** The chat of the Swarm, from its first message to the calls below the reply. */
const chat = (screen) => /◆ coordinator → parser[^]*coordinator {2}swarm create Audit/.exec(screen)?.[0];

test("a Swarm's chat says who speaks to whom while the reply streams, and is the same after a restart", async (t) => {
  const swarm = callsOwnTool("s", "completed", { name: "swarm", rawInput: { action: "create", title: "Audit" } });
  const updates = [swarm, says("I ask the parser. "), says("Both places have a test now.", { delayMs: 5000 })];
  const { pi, agy, data } = await packed(t, [{ swarm: { parser: PARSER }, updates }]);
  const options = { session: "swarm", args: ON_AGY, columns: 90, rows: 44 };
  let ui = pi.terminal(t, options);
  // What the user opens is there at once.
  const soon = (check, what) => ui.see(check, what, 5_000);
  await ui.see("gemini-4-neon");
  ui.send("/swarm find the dropped tokens");
  await ui.see("I ask the parser.");
  const [{ sessionId: root }] = agy.requests("session/prompt");
  data.post(root, { agent: "coordinator", kind: "brief", text: "@parser Find every place that drops a token." });
  data.write("p", speaks("", [read, grep]), ownTool(read), ownTool(grep), speaks("", [post]), ownTool(post));
  data.post(root, { agent: "parser", text: "@coordinator **Two places**: `parser.ts:214` and `lexer.ts:96`." });

  const live = await ui.see("Two places: parser.ts:214");
  assert.match(live, /● parser → coordinator {2}#2 · \d\d:\d\d\n {3}worker · gemini-4-neon-high · Find every place/);
  assert.match(live, /▸ 2 calls: read_file, grep/);
  assert.match(live, /parser → coordinator[^]*I ask the parser\./, "the message stands above the reply that streams");
  assert.match(live, /◆ Audit {2}[^]*◐ parser [^]*parser → coordinator: Two places/, "above the editor");

  ui.clickOn("▸ 2 calls");
  await ui.see(/✓ read_file parser\.ts\s+✓ grep dropToken/, "the calls, opened by a click");
  ui.clickOn("▾ 2 calls");
  ui.clickOn("◐ Audit");
  await soon(/─ Audit ─[^]*everyone[^]*◐ {2}parser/, "all agents, from the row below the input field");
  ui.key("Escape");
  await soon((screen) => !screen.includes("everyone"), "the chat");

  await ui.see("Both places have a test now.");
  const done = chat(await ui.see(chat, "the calls below the reply"));
  assert.match(done, /parser → coordinator[^]*◆ coordinator → you.*\n+ I ask the parser\. Both places/);
  await until(() => agy.requests("session/prompt").length === 1, "one prompt, and nothing of the chat in another");
  await ui.exit();

  ui = pi.terminal(t, options);
  const again = await ui.see(/coordinator → you[^]*Both places have a test now\./);
  assert.equal(chat(again), done);
  assert.match(again, /Swarm “Audit” is over[^]*1 done · 1 stopped\n +AGY ended while some of them were still at work/);
  ui.send("/agy activity @parser");
  const activity = await soon(/─ parser /);
  assert.match(
    activity,
    /worker · gemini-4-neon-high[^]*Find every place that drops a token\.[^]*✓ {2}read_file +parser\.ts/,
  );
  ui.key("Enter");
  await soon(
    /─ parser → coordinator ─[^]*@coordinator Two places: parser\.ts:214 and lexer\.ts:96\./,
    "the newest message in full",
  );
  ui.key("Escape");
  await soon(/─ parser ─/, "the list it was opened from");
  ui.key("Escape");
  await soon(/─ Audit ─[^]*1 done · 1 stopped[^]*everyone[^]*coordinator +done[^]*parser +stopped/, "all agents");
  ui.key("Escape");
  await soon((screen) => !screen.includes("everyone"), "the chat");
  await ui.exit();
});
