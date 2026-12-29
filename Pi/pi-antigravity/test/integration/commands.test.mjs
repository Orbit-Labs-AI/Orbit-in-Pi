import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { AgyProcess } from "../../src/acp/agy-process.ts";
import { AgyPanes } from "../../src/panes/panes.ts";
import { AgySettings } from "../../src/settings.ts";
import { callsOwnTool, says } from "../support/agy.mjs";
import { ACCOUNT, PiWithAgy } from "../support/pi.mjs";

const own = (pi) => join(pi.accountHome(), ".gemini", "antigravity-cli");

test("the old settings commands and /agy set share validation, persistence and reset", async (t) => {
  const pi = await PiWithAgy.start(t);
  const config = () => pi.state("config.json");
  for (const text of [
    "profile native",
    "mode plan",
    "strict-codemode off",
    "auto-swarm-pane off",
    "set steer.mode interrupt",
  ])
    await pi.session.prompt(`/agy ${text}`);
  assert.deepEqual(config().acp, { profile: "orchestration", mode: "plan" });
  assert.deepEqual(
    [config().tools.codemodeOnly, config().rex.swarmPane, config().steer.mode],
    [false, false, "interrupt"],
  );
  await pi.session.prompt("/agy set acp.sessionTimeoutMs 5");
  assert.match(pi.ui.text, /acp\.sessionTimeoutMs takes a whole number from 1000 to 300000/);
  assert.equal(config().acp.sessionTimeoutMs, undefined);
  await pi.session.prompt("/agy set commands.native on");
  assert.match(pi.ui.text, /applies after \/reload/);
  await pi.session.prompt("/agy reset steer.mode");
  assert.equal(config().steer, undefined);
  assert.equal(config().commands.native, true);
  await pi.session.prompt("/agy reset all");
  assert.deepEqual(config(), { schema: 1, accounts: { list: [{ id: ACCOUNT, label: ACCOUNT }] } });
});

test("status and switching to default mode warn when AGY will not ask for permission", async (t) => {
  const pi = await PiWithAgy.start(t);
  writeFiles(own(pi), { "settings.json": { toolPermission: "always-proceed" } });
  for (const args of ["status", "mode default", "set acp.mode default"]) {
    const before = pi.ui.notices.length;
    await pi.session.prompt(`/agy ${args}`);
    const shown = pi.ui.notices.slice(before);
    assert.ok(
      shown.some(({ message }) => message.includes("always-proceed")),
      args,
    );
  }
});

test("status shows the active account's conversation databases and how to preview cleanup, without running it", async (t) => {
  const pi = await PiWithAgy.start(t);
  writeFiles(own(pi), {
    "conversations/one.db": "x".repeat(8_192),
    "conversations/one.db-wal": "y".repeat(4_096),
    "conversations/two.db": "z".repeat(4_096),
    "conversations/other.txt": "noise".repeat(10_000),
  });
  await pi.session.prompt("/agy status");
  assert.match(pi.ui.text, /16 KB[^\n]*antigravity-1[^\n]*\/agy conversations clean/);
  assert.equal(
    pi.agy.commands.some((command) => command.startsWith("conversations")),
    false,
  );
});

test("status identifies a running process left on an older release of agy", async (t) => {
  let text;
  const panel = ({ rows }) => (text = rows(400).join("\n"));
  const pi = await PiWithAgy.start(t, { scenario: { version: "1.6.1" }, answers: { panel } });
  await pi.ask("start");
  pi.agy.play({ version: "1.6.2" });
  pi.agy.install("new version");
  await pi.session.prompt("/agy status");
  assert.match(text, /agy +1\.6\.2 · .* · agy update daily/);
  assert.match(text, /strict +pid \d+ · 1 session · agy 1\.6\.1, moves to 1\.6\.2 when idle/);
});

test("status names a conversation in full, also on a phone", async (t) => {
  const seen = new Map();
  const panel = ({ rows }) => [32, 80].forEach((columns) => seen.set(columns, rows(columns)));
  const pi = await PiWithAgy.start(t, { answers: { panel } });
  await pi.ask("start");
  await pi.session.prompt("/agy status");
  for (const [columns, rows] of seen) {
    const text = rows.map((row) => row.trim()).join("");
    assert.ok(text.includes(pi.binding().strictSessionId), `${columns} columns`);
    assert.ok(rows.every((row) => row.length <= columns));
  }
});

const CHANGELOG = Array.from({ length: 300 }, (_, line) => `· change ${line}`).join("\n");

test("a long text of agy's opens to be read to its end", async (t) => {
  const seen = [];
  const panel = ({ rows, press }) => {
    seen.push(rows(40, 15).join("\n"));
    press("G");
    seen.push(rows(40, 15).join("\n"));
  };
  const pi = await PiWithAgy.start(t, { scenario: { cli: { changelog: CHANGELOG } }, answers: { panel } });
  await pi.session.prompt("/agy changelog");
  assert.match(seen[0], /· change 0$/m);
  assert.match(seen[1], /· change 299$/m);
});

test("a client without Pi's terminal is told where the rest of a long text is", async (t) => {
  const pi = await PiWithAgy.start(t, { mode: "rpc", scenario: { cli: { changelog: CHANGELOG } } });
  await pi.session.prompt("/agy changelog");
  const [, path] = /· change 39\n… 260 more lines: (\S+)$/.exec(pi.ui.text);
  assert.equal(readFileSync(path, "utf8"), CHANGELOG);
});

test("the orchestrator commands preserve AGY's other settings and select a preset in Pi", async (t) => {
  const pi = await PiWithAgy.start(t);
  writeFiles(own(pi), { "settings.json": { verbosity: "high" } });
  for (const args of ["planner claude-opus-5-5 high", "executor gemini-4-hydrogen medium", "status"])
    await pi.session.prompt(`/agy orchestrator ${args}`);
  assert.deepEqual(readJson(join(own(pi), "settings.json")), {
    verbosity: "high",
    orchestrator: { planner: "claude-opus-5-5-high", executor: "gemini-4-hydrogen-medium" },
  });
  assert.match(pi.ui.text, /claude-opus-5-5 \(high\)[^]*gemini-4-hydrogen \(medium\)/);
  await pi.session.prompt("/agy orchestrator neon");
  assert.equal(pi.session.model.id, "gemini-pro-orchestrator-neon");
});

test("context comes from the selected account's conversation", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ updates: [says("Done.")], tokens: { input: 12_000, cacheRead: 36_000 } }] },
  });
  await pi.ask("go");
  await pi.session.prompt("/agy context");
  assert.match(pi.ui.text, /12,000 new · 36,000 read from the cache[^]*cache hits +75\.0%/);
});

test("unbind forgets just this session until asked to forget all", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.ask("one");
  const first = pi.sessionId;
  await pi.runtime.newSession();
  await pi.ask("two");
  const second = pi.binding().strictSessionId;
  await pi.session.prompt("/agy unbind");
  await until(() => !pi.binding(), "this session's binding to be removed");
  assert.ok(pi.agy.requests("session/close").some(({ sessionId }) => sessionId === second));
  assert.deepEqual(Object.keys(pi.bindings), [`${first}::${ACCOUNT}`]);
  await pi.session.prompt("/agy unbind all");
  await until(() => !Object.keys(pi.bindings).length, "all bindings to be removed");
});

test("CLI commands reach agy without a model prompt, and changing saved conversations defaults to preview", async (t) => {
  const commands = {
    credits: "-p /credits --output-format text",
    "compact --dry-run": "conversations compact --dry-run",
    conversations: "conversations list",
    "conversations clean": "conversations clean --dry-run",
    "conversations compact --yes": "conversations compact --yes",
    "remote-control status": "remote-control status",
    mcp: "mcp list",
    plugins: "plugins list",
    hooks: "-p /hooks --output-format text",
    permissions: "-p /permissions --output-format text",
  };
  const cli = Object.fromEntries(Object.values(commands).map((command) => [command, "ok"]));
  const pi = await PiWithAgy.start(t, { scenario: { cli } });
  for (const [args, expected] of Object.entries(commands)) {
    await pi.session.prompt(`/agy ${args}`);
    assert.equal(pi.agy.commands.at(-1), expected);
  }
  assert.deepEqual(pi.agy.prompts, []);
});

test("agents falls back to both agent.md folders and Markdown files", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { cli: { agents: "" } } });
  writeFiles(join(pi.home, ".gemini", "config", "agents"), {
    "reviewer/agent.md": "# Reviewer",
    "writer.md": "# Writer",
  });
  await pi.session.prompt("/agy agents");
  assert.match(pi.ui.text, /reviewer, writer/);
});

test("Swarm controls use the coordinator, and closing its board keeps it available for status", async (t) => {
  const swarm = { "worker-1": { conversation_id: "w1", role: "worker", phase: "RUNNING" } };
  const updates = [callsOwnTool("s", "completed", { name: "swarm", rawInput: { action: "create" } }), says("Started")];
  const pi = await PiWithAgy.start(t, {
    settings: { commands: { native: true }, rex: { swarmPane: false } },
    scenario: { prompts: [{ match: "/swarm", swarm, updates }] },
    answers: { select: (_title, labels) => labels.find((label) => label.includes("worker.md")) },
  });
  await pi.ask("start");
  await pi.session.prompt("/swarm audit");
  await pi.asked("session/prompt", 2);
  await pi.session.waitForIdle();
  const { strictSessionId: strict, orchSessionId: orch, activeSwarmConvId } = pi.binding();
  assert.equal(activeSwarmConvId, orch);
  pi.data().post(orch, { agent: "worker-1", text: "Found it." });
  const views = [];
  const panes = AgyPanes.prototype;
  t.mock.method(panes, "view", async ({ command }, { id, accountId }) => {
    views.push([command, id, accountId]);
    return true;
  });
  t.mock.method(panes, "page", async (page, { id, accountId }) => void views.push([page, id, accountId]));
  const close = t.mock.method(panes, "close", async () => true);
  for (const action of ["board", "web", "board conv-123", "close", "status"])
    await pi.session.prompt(`/swarm ${action}`);
  assert.deepEqual(views, [
    ["/swarm board", orch, ACCOUNT],
    ["swarm-web", orch, ACCOUNT],
    ["/swarm board", "conv-123", ACCOUNT],
  ]);
  assert.equal(close.mock.calls[0].arguments[0], "swarm-board");
  assert.match(pi.ui.text, /Audit \(board #1\)/);
  assert.ok(pi.ui.text.includes(orch));
  await until(() => !pi.binding().activeSwarmConvId, "the board to close");
  assert.equal(pi.binding().lastSwarmConvId, orch);
  const brain = join(own(pi), "brain");
  writeFiles(brain, {
    [`${strict}/report.md`]: "",
    [`${strict}/reports/v2/nested.md`]: "",
    [`${strict}/reports/v2/extra/skip.md`]: "",
    [`${orch}/plan.md`]: "",
    "w1/worker.md": "",
  });
  const open = t.mock.method(panes, "file", async () => undefined);
  await pi.session.prompt("/artifact");
  const labels = pi.ui.dialogs.at(-1).options.join("\n");
  assert.match(labels, /report\.md \[strict/);
  assert.match(labels, /reports\/v2\/nested\.md/);
  assert.match(labels, /plan\.md \[orch/);
  assert.match(labels, /worker\.md \[swarm:worker-1/);
  assert.doesNotMatch(labels, /skip\.md|members\.json/);
  assert.equal(open.mock.calls[0].arguments[0], join(brain, "w1", "worker.md"));
});

for (const replaced of [false, true])
  test(`account removal ${replaced ? "stops before closing a replacement" : "keeps a concurrent addition"} during confirmation`, async (t) => {
    const extra = { id: "antigravity-2", label: "Other" };
    const original = { id: ACCOUNT, label: ACCOUNT };
    const pi = await PiWithAgy.start(t, {
      answers: {
        confirm: () => {
          const entry = replaced ? { ...original, home: join(pi.root, "replacement") } : original;
          new AgySettings().writeSection("accounts", { list: [entry, extra] });
          return true;
        },
      },
    });
    await pi.ask("start");
    const conversation = pi.binding().strictSessionId;
    // Removal stops AGY immediately after sending close. Its process may exit before it logs the last request.
    const sent = t.mock.method(AgyProcess.prototype, "request");
    await pi.session.prompt(`/agy accounts remove ${ACCOUNT} --purge`);
    const { list } = pi.state("config.json").accounts;
    assert.deepEqual(list.at(-1), extra);
    const closed = sent.mock.calls.flatMap(({ arguments: [method, params] }) =>
      method === "session/close" ? [params] : [],
    );
    if (replaced) {
      assert.match(pi.ui.text, /account changed/i);
      assert.equal(pi.binding().strictSessionId, conversation);
      assert.deepEqual(closed, []);
    } else {
      assert.deepEqual(list, [extra]);
      assert.equal(pi.binding(), undefined);
      assert.deepEqual(closed, [{ sessionId: conversation }]);
      await pi.agy.ended();
    }
  });
