import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { agentFile, agentHash, carrierHash, carrierPrompt } from "../../src/carrier/agent.ts";
import { CarrierHome, sweepCarrierHomes } from "../../src/carrier/home.ts";
import { bridgeServers, orchestrationArguments, strictArguments } from "../../src/carrier/launch.ts";

const ENDPOINT = { port: 43210, url: "http://127.0.0.1:43210/mcp", token: "secret-tok-123" };
const tool = (name, description = "", inputSchema = { type: "object" }) => ({ name, description, inputSchema });

test("Pi's own prompt reaches AGY with one phrase reworded and one line left out, and nothing else changed", async () => {
  const pi = new URL("./core/system-prompt.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href;
  const { buildSystemPrompt } = await import(pi);
  const prompt = buildSystemPrompt({
    cwd: "/work",
    selectedTools: ["read", "bash", "edit", "write"],
    contextFiles: [{ path: "/work/AGENTS.md", content: "Use tabs." }],
    skills: [],
  });
  const [phrase, line] = ["inside pi, a coding agent harness", "- When asked about: extensions (docs/"];
  const lines = prompt.split("\n");
  assert.equal(lines.filter((text) => text.includes(phrase)).length, 1, "the installed Pi still writes the phrase");
  assert.equal(lines.filter((text) => text.startsWith(line)).length, 1, "and the line");
  assert.deepEqual(
    carrierPrompt(prompt).split("\n"),
    lines
      .filter((text) => !text.startsWith(line))
      .map((text) => text.replace(phrase, "inside the pi coding agent harness")),
  );
  assert.match(carrierPrompt("  "), /pi coding agent harness/, "an empty prompt would bring AGY's own back");
});

test("the carrier is an agent with nothing of AGY's own, which names Pi's tools and how their results arrive", () => {
  const [, frontmatter, body] = agentFile([tool("codemode"), tool("read")]).split("---\n");
  assert.deepEqual(frontmatter.trim().split("\n").slice(2), [
    "mainAgent: true",
    "subagent: false",
    "model: inherit",
    "excludeDefaultComponents: true",
    "inheritCustomizations: false",
    "inheritMcp: true",
    "tools: []",
    "skills: []",
    "rules: []",
    "agents: []",
  ]);
  assert.equal(frontmatter.includes("mcpServers"), false, "with that key AGY takes its default agent, without a word");
  assert.match(body, /`mcp_pi-bridge_codemode`, `mcp_pi-bridge_read`; never call `list_resources`/);
  assert.match(body, /`Script completed` or `Tool completed` means the call succeeded/);
  assert.match(body, /over 48 kB/);
});

test("a conversation is tied to its agent file, a process to all that its tools say", () => {
  const schema = { type: "object", properties: { code: { type: "string" } }, required: ["code"] };
  const reordered = { required: ["code"], properties: { code: { type: "string" } }, type: "object" };
  const [before, after] = [
    [tool("codemode", "docs of Pi 1.10", schema)],
    [tool("codemode", "docs of Pi 1.11", schema)],
  ];
  assert.equal(agentHash(before), agentHash(after), "an update of Pi keeps the conversations");
  assert.notEqual(carrierHash(before), carrierHash(after), "but starts a process that has the new description");
  assert.equal(carrierHash(before), carrierHash([tool("codemode", "docs of Pi 1.10", reordered)]));
  assert.notEqual(agentHash(before), agentHash([...before, tool("read")]));
});

test("a carrier's home has its agent, Pi's tools and the account's data, and none of the user's own AGY", (t) => {
  const root = tempDir(t);
  const gemini = join(root, ".gemini");
  writeFiles(gemini, {
    "GEMINI.md": "the user's instructions",
    "config/skills/x/SKILL.md": "",
    "config/mcp_config.json": { mcpServers: { foreign: {} } },
    "antigravity-cli/marker": "the account's data",
  });
  const folder = join(root, "acp-homes");
  const account = { appDataDir: join(gemini, "antigravity-cli") };
  const home = new CarrierHome({ account, endpoint: ENDPOINT, tools: [tool("codemode"), tool("read")] }, folder);
  assert.deepEqual(readdirSync(home.dir).sort(), ["antigravity-cli", "config"]);
  assert.deepEqual(readdirSync(join(home.dir, "config")).sort(), ["agents", "hooks.json", "mcp_config.json"]);
  assert.equal(lstatSync(join(home.dir, "antigravity-cli")).isSymbolicLink(), true);
  assert.equal(readFileSync(join(home.dir, "antigravity-cli", "marker"), "utf8"), "the account's data");
  assert.deepEqual(readJson(join(home.dir, "config", "hooks.json")), {});
  assert.deepEqual(readJson(join(home.dir, "config", "mcp_config.json")).mcpServers, {
    "pi-bridge": {
      url: ENDPOINT.url,
      headers: { "x-bridge-token": ENDPOINT.token },
      timeoutSeconds: 1800,
      tools: { codemode: { eager: true }, read: { eager: true } },
    },
  });
  assert.equal(lstatSync(join(home.dir, "config", "mcp_config.json")).mode & 0o777, 0o600, "it holds the token");
  home.remove();
  assert.equal(existsSync(home.dir), false);
  assert.equal(existsSync(join(account.appDataDir, "marker")), true, "only the link goes");
  const offline = new CarrierHome({ account, endpoint: null }, folder);
  assert.deepEqual(readJson(join(offline.dir, "config", "mcp_config.json")), { mcpServers: {} });
});

test("the homes of a Pi that has crashed go at the next start, those of a running one stay", (t) => {
  const folder = tempDir(t);
  const [dead, alive, other] = ["strict-aaaaaaaaaaaaaaaa-999999999", `strict-bbbbbbbbbbbbbbbb-${process.pid}`, "mine"];
  for (const name of [dead, alive, other]) mkdirSync(join(folder, name));
  writeFileSync(join(folder, dead, "x"), "");
  sweepCarrierHomes(folder);
  assert.deepEqual(readdirSync(folder).sort(), [other, alive]);
  sweepCarrierHomes(join(folder, "missing"));
});

test("both profiles are started with the arguments AGY needs for them", () => {
  assert.equal(
    strictArguments({ dir: "/home" }, "/log").join(" "),
    "acp --agent orbit-strict-codemode --include-default-customizations=false --gemini-dir /home --log-file /log --disable-telemetry",
  );
  assert.equal(
    orchestrationArguments("/log").join(" "),
    "acp --include-default-customizations=true --log-file /log --disable-telemetry",
  );
  assert.equal(
    orchestrationArguments("/log", { skipPermissions: true }).join(" "),
    "acp --include-default-customizations=true --dangerously-skip-permissions --log-file /log --disable-telemetry",
  );
});

test("AGY's own profile gets Pi's tools with each session, whose id tells its calls apart", () => {
  assert.deepEqual(bridgeServers(ENDPOINT, "pi-1"), [
    {
      name: "pi-bridge",
      type: "http",
      url: ENDPOINT.url,
      headers: [
        { name: "x-bridge-token", value: ENDPOINT.token },
        { name: "x-pi-session-id", value: "pi-1" },
      ],
    },
  ]);
  assert.deepEqual(bridgeServers(null, "pi-1"), []);
});
