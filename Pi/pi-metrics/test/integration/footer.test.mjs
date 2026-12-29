import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { SETTINGS } from "../../src/settings.ts";
import { agentFolder } from "../support/extension.mjs";
import { metricsSession, reply } from "../support/session.mjs";

const pressFooterKey = (s) => s.shortcuts.get(SETTINGS["keys.footer"].fallback).handler(s.ctx);

test("the footer shows its measurements in the current theme, fits every width and passes no control sequence on", async (t) => {
  const s = await metricsSession(t, { statuses: new Map([["translator", "Translator on\nready"]]) });
  s.sm.appendSessionInfo("session\nname\x1b]2;hostile title\x07");
  await s.emit("session_start");
  await s.respond();
  for (const width of [1, 2, 8, 20, 40, 60, 80, 100, 180]) {
    const lines = s.screen.footer.render(width);
    assert.ok(lines.length > 0);
    assert.ok(
      lines.every((line) => visibleWidth(line) <= width && !/[\n]|\x1b\]/.test(line)),
      `at ${width}`,
    );
  }
  for (const label of ["◷ TTFT", "↯ EFF TPS", "↗ IN", "↙ OUT", "◫ CTX", "◈ CACHE", "◇ COST", "Translator on ready"])
    assert.ok(s.screen.view().includes(label), label);
  s.ctx.model = { provider: "other", id: "new", contextWindow: 1000 };
  await s.emit("model_select");
  assert.match(s.screen.view(), /other\/new · high \(last: fixture\/model\)/);
  s.ctx.ui.theme = { fg: (_color, text) => `<${text}>`, bold: (text) => text };
  assert.ok(
    s.screen.footer.render(180).some((line) => line.includes("<TTFT>")),
    "not the colours of the theme before",
  );
});

test("the context turns red from what it will be once the pending part is counted", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  assert.ok(!s.screen.footer.render(180).some((line) => line.includes("\x1b[31m◫")));
  s.sm.appendMessage({ role: "user", content: "x".repeat(2800), timestamp: 2 });
  await s.emit("turn_start");
  assert.ok(
    s.screen.footer.render(180).some((line) => line.includes("\x1b[31m◫")),
    "245 counted and 700 to come, of 1000",
  );
});

test("the context counts what the provider reported, and marks Pi's estimate of the rest as one", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  s.sm.appendMessage({ role: "user", content: "x".repeat(2000), timestamp: 1 });
  await s.emit("turn_start");
  assert.match(s.screen.view(), /CTX \S+ ≈50\.0% · ≈500\/1k/, "no reply has counted it yet");
  await s.emit("context_with_system", { messages: [] });
  await s.finish(reply());
  await s.emit("agent_end");
  await s.emit("agent_settled", { aborted: false });
  s.sm.appendMessage({ role: "user", content: "x".repeat(1020), timestamp: 2 });
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  assert.match(s.screen.view(), /CTX \S+ 24\.5% · 245\/1k \+≈255/, "the prompt just sent is not counted yet");
  const streamed = (totalTokens, extra = {}) => ({
    message: reply({ usage: { ...reply().usage, totalTokens }, ...extra }),
    assistantMessageEvent: { type: "text_delta", delta: "x" },
  });
  await s.emit("message_update", streamed(610));
  assert.match(
    s.screen.view(),
    /CTX \S+ 61\.0% · 610\/1k(?! \+)/,
    "the running request's own count replaces the estimate",
  );
  await s.emit("provider_stream_event", { data: { type: "usage_update", used: 700, size: 1000 } });
  assert.match(s.screen.view(), /CTX \S+ 70\.0% · 700\/1k(?! \+)/, "and so does Antigravity's");
  const marker = { contract: "orbit.pi-metrics.usage.v1", kind: "synthetic" };
  await s.emit("message_update", streamed(999, { orbitUsage: marker }));
  assert.match(s.screen.view(), /70\.0% · 700\/1k/, "a placeholder is no count");
});

test("a stream outside a measured request, such as Pi's cache warming, changes nothing", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const before = s.screen.view();
  await s.emit("provider_stream_event", { data: { type: "usage_update", used: 999, size: 1000 } });
  assert.equal(s.screen.view(), before);
});

test("the live rate shows only while output arrives, and never carries over to the next request", async (t) => {
  agentFolder(t, { config: { schema: 1, recording: { samples: true }, thinking: { indicator: false } } });
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(500);
  assert.match(s.screen.view(), /TTFT … 500ms/);
  await s.delta("text_delta", "abcd");
  assert.doesNotMatch(s.screen.view(), /OBS TPS/, "one delta gives no rate");
  s.clock.tick(1100);
  await s.delta("text_delta", "efgh");
  assert.match(s.screen.view(), /OBS TPS ≈2\.0 tok\/s/);
  s.clock.tick(4000);
  assert.doesNotMatch(s.screen.view(), /OBS TPS/);
  assert.equal(s.clock.timers.size, 1, "hidden, the rate is still sampled");
  await s.delta("thinking_delta", "abcdefgh");
  s.clock.tick(4250);
  assert.match(s.screen.view(), /OBS TPS ≈1\.0 tok\/s/);
  await s.emit("message_end", { message: reply({ stopReason: "aborted" }) });
  assert.match(s.screen.view(), /aborted/);
  assert.doesNotMatch(s.screen.view(), /OBS TPS/);
  const samples = s.saved("orbit.pi-metrics.trace.v2").flatMap((trace) => trace.samples ?? []);
  assert.ok(
    samples.some((sample) => sample.tps === 0),
    "silence is recorded as well",
  );
  await s.emit("context_with_system", { messages: [] });
  assert.doesNotMatch(s.screen.view(), /OBS TPS/);
});

test("a long wait for the first token is no part of the decode rate, live, in the summary or after a restart", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(20_000);
  await s.delta("text_delta", "a");
  s.clock.tick(20_600);
  await s.delta("text_delta", "x".repeat(49));
  assert.match(s.screen.view(), /EFF TPS — +⋯ OBS TPS ≈24\.5 tok\/s/);
  s.clock.tick(25_000);
  await s.finish(reply());
  await s.emit("agent_end");
  await s.emit("agent_settled", { aborted: false });
  assert.deepEqual(s.requests[0].decoded, [39.2, 4900]);
  assert.match(s.screen.view(), /EFF TPS 8\.0 tok\/s/);
  assert.match(await s.command(), /Effective TPS 8\.0 tok\/s[^]*TTFT and tool time are excluded/);
  await s.emit("session_start");
  assert.match(s.screen.view(), /EFF TPS 8\.0 tok\/s/);
});

test("a failed request cannot hide the activity's rate or set the next request's wait", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  await s.finish(reply({ stopReason: "error" }));
  await s.emit("agent_end");
  await s.respond(reply({ stopReason: "toolUse" }));
  await s.emit("context_with_system", { messages: [] });
  s.clock.tick(s.clock.now + 1750);
  assert.match(s.screen.view(), /EFF TPS [\d.]+ tok\/s · so far/);
  assert.match(s.screen.view(), /TTFT … 1\.75s/);
  await s.delta("text_delta", "first");
  s.clock.tick(s.clock.now + 2000);
  assert.match(s.screen.view(), /TTFT 1\.75s/);
  await s.finish(reply());
  await s.emit("agent_end");
  await s.emit("agent_settled", { aborted: false });
  assert.match(s.screen.view(), /TTFT 1\.75s/);
});

test("the decode rate holds the last estimate through tools, continuations and streams until there is a new one", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.emit("context_with_system", { messages: [] });
  assert.match(s.screen.view(), /EFF TPS —/, "no number is made up before the first");
  await s.emit("session_start");
  await s.respond(reply({ stopReason: "toolUse" }));
  assert.match(s.screen.view(), /EFF TPS 57\.1 tok\/s · so far/);
  await s.emit("tool_execution_start", { toolCallId: "tool", toolName: "read" });
  s.clock.tick(35_000);
  await s.emit("tool_execution_end", { toolCallId: "tool", toolName: "read", isError: false });
  assert.match(s.screen.view(), /EFF TPS 57\.1 tok\/s · so far/);
  await s.emit("agent_end");
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  for (const [index, type] of ["thinking_delta", "text_delta", "toolcall_delta"].entries()) {
    assert.match(s.screen.view(), /EFF TPS 57\.1 tok\/s · so far/);
    s.clock.tick(40_000 + index * 500);
    await s.delta(type, "abcd");
  }
  s.clock.tick(42_000);
  const stored = reply();
  stored.usage.output = 200;
  await s.finish(reply(), { stored });
  assert.match(s.screen.view(), /EFF TPS 24\.4 tok\/s · so far/);
  await s.emit("agent_end");
  assert.match(s.screen.view(), /EFF TPS 67\.0 tok\/s · so far/, "the stored usage corrects the provisional one");
  await s.emit("agent_settled", { aborted: false });
  assert.match(s.screen.view(), /EFF TPS 67\.0 tok\/s(?! ·)/);
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  assert.match(s.screen.view(), /EFF TPS 67\.0 tok\/s · last/, "also into a new activity");
});

test("an estimate that the stored reply invalidates is withdrawn, and the one before it returns", async (t) => {
  for (const prior of [false, true]) {
    for (const invalid of ["zero-output", "error"]) {
      const s = await metricsSession(t);
      await s.emit("session_start");
      if (prior) await s.respond();
      s.clock.tick(s.clock.now + 40_000);
      const start = s.clock.now;
      await s.emit("agent_start");
      await s.emit("context_with_system", { messages: [] });
      s.clock.tick(start + 10_000);
      await s.delta("text_delta", "abcd");
      s.clock.tick(start + 10_600);
      await s.delta("text_delta", "abcd");
      const stored = reply({ stopReason: invalid === "error" ? "error" : "stop" });
      if (invalid === "zero-output") stored.usage.output = 0;
      await s.finish(reply(), { stored });
      assert.match(s.screen.view(), /EFF TPS 40\.0 tok\/s · so far/);
      await s.emit("agent_end");
      await s.emit("agent_settled", { aborted: false });
      assert.equal(s.requests.at(-1).decoded, null);
      const expected = prior ? /EFF TPS 57\.1 tok\/s · last/ : /EFF TPS —/;
      const name = `${prior ? "with" : "without"} an estimate before: ${invalid}`;
      assert.match(s.screen.view(), expected, name);
      await s.emit("session_start");
      assert.match(s.screen.view(), expected, `${name}, after a restart`);
      assert.match(await s.command(), prior ? /coverage 1\/2 requests/ : /coverage 0\/1 requests/);
    }
  }
});

test("the held estimate belongs to its branch, and showing it changes no measurement", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  const { id: first } = await s.respond(reply({ stopReason: "toolUse" }));
  const branch = s.sm.getLeafId();
  await s.respond(reply({ stopReason: "error" }));
  const before = JSON.stringify(s.sm.getEntries());
  assert.equal(s.requests.at(-1).decoded, null);
  assert.match(s.screen.view(), /error[^]*EFF TPS 57\.1 tok\/s(?! · last)/);
  await s.command("footer off");
  await s.command("footer on");
  assert.match(s.screen.view(), /EFF TPS 57\.1 tok\/s(?! · last)/);
  await s.emit("session_start");
  assert.match(s.screen.view(), /EFF TPS 57\.1 tok\/s(?! · last)/);
  s.sm.branch(branch);
  await s.emit("session_tree");
  assert.match(s.screen.view(), /incomplete[^]*EFF TPS 57\.1 tok\/s/);
  s.sm.branch(first);
  await s.emit("session_tree");
  assert.match(s.screen.view(), /incomplete[^]*EFF TPS 57\.1 tok\/s/, "the record of a reply goes with it");
  assert.equal(JSON.stringify(s.sm.getEntries()), before);
});

test("tokens and cost cover the whole session, requests and timing only the branch", async (t) => {
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  const branch = s.sm.getLeafId();
  await s.respond();
  s.sm.branch(branch);
  await s.emit("session_tree");
  assert.match(await s.command(), /1 recorded requests/);
  assert.match(s.screen.view(), /IN 240/);
  s.sm.resetLeaf();
  await s.emit("session_tree");
  assert.match(await s.command(), /0 recorded requests/);
  assert.match(s.screen.view(), /TTFT — obs[^]*IN 240/);
});

test("a click, the shortcut and the command fold the footer, without touching the session or the prompt", async (t) => {
  const s = await metricsSession(t, { statuses: new Map([["lsp", "LSP: idle"]]) });
  await s.emit("session_start");
  const rows = () => s.screen.footer.render(180).length;
  const mouse = (type, change = {}) =>
    s.screen.footer.handleMouse({
      type,
      button: "left",
      x: 178,
      y: 0,
      width: 180,
      height: 3,
      ctrl: false,
      alt: false,
      shift: false,
      ...change,
    });
  assert.equal(rows(), 3);
  assert.deepEqual(mouse("press"), { handled: true, render: false });
  assert.equal(rows(), 3, "a press alone does nothing");
  assert.equal(mouse("release"), undefined);
  assert.deepEqual(mouse("click"), { handled: true, render: true });
  assert.equal(rows(), 1);
  assert.deepEqual(mouse("press", { x: 164 }), { handled: true, render: false }, "More has its own place");
  assert.equal(mouse("click"), undefined, "the button went down somewhere else");
  assert.equal(rows(), 1);
  for (const change of [{ x: 0 }, { button: "right" }, { ctrl: true }, { y: 1 }, { width: 100 }])
    assert.equal(mouse("click", change), undefined, JSON.stringify(change));
  assert.equal(mouse("wheel"), undefined);
  await s.command("footer collapse");
  assert.equal(rows(), 1);
  await pressFooterKey(s);
  assert.equal(rows(), 3);
  await s.command("footer toggle");
  assert.equal(rows(), 1);
  await s.command("footer expand");
  await s.command("footer expand");
  assert.equal(rows(), 3);
  assert.equal(s.sm.getEntryCount(), 0);
  await s.command("footer collapse");
  await s.respond();
  assert.equal(s.requests.length, 1, "a folded footer still records");
  assert.match(await s.details(), /EFF TPS 57\.1 tok\/s[^]*CACHE[^]*LSP: idle \(hidden when idle\)/);
  assert.doesNotMatch(JSON.stringify(s.sm.getEntries()), /LSP: idle/);
  s.screen.statuses.set("lsp", "LSP: restart failed");
  assert.match(s.screen.view(), /LSP: restart failed/);
});

test("the footer is Pi's or another extension's until the user asks for it, and it is given back whole", async (t) => {
  const other = () => ({ render: () => ["other footer"] });
  const s = await metricsSession(t, { flags: { "metrics-no-footer": true }, tuiMode: "regular" });
  await s.emit("session_start");
  await pressFooterKey(s);
  await s.command("footer collapse");
  assert.equal(s.screen.footer, undefined, "neither the shortcut nor a fold puts it up");
  await s.command("footer on");
  const own = s.screen.footer;
  own.render(180);
  assert.equal(
    own.handleMouse({ type: "click", button: "left", x: 178, y: 0, width: 180 }),
    undefined,
    "no clicks outside fullscreen",
  );
  await pressFooterKey(s);
  assert.equal(s.screen.footer.render(180).length, 1);
  await s.command("footer off");
  assert.deepEqual([s.screen.footer, s.screen.branchListeners.size], [undefined, 0]);
  await s.command("footer on");
  assert.equal(s.screen.footer.render(180).length, 1, "it comes back as it was folded");
  s.ctx.ui.setFooter(other);
  await pressFooterKey(s);
  await s.command("footer expand");
  await s.command("footer off");
  assert.deepEqual(s.screen.footer.render(80), ["other footer"], "what displaced it stays");
  assert.match(await s.details(), /statuses are unavailable/);
  await s.command("footer on");
  assert.match(s.screen.view(), /TTFT/, "an explicit on takes it back");
  await s.emit("session_shutdown");
  await s.emit("session_shutdown");
  assert.equal(s.clock.timers.size, 0);
});

test("after an uninstall a package loaded with -e records nothing more and puts nothing up again", async (t) => {
  agentFolder(t, { config: { schema: 1 } });
  const s = await metricsSession(t);
  await s.emit("session_start");
  await s.respond();
  assert.ok(s.screen.footer);
  assert.match(await s.command("uninstall"), /Stop passing it with -e/);
  const count = s.saved("orbit.pi-metrics.v3").length;
  await s.respond().catch(() => undefined);
  await s.emit("session_start");
  assert.equal(s.saved("orbit.pi-metrics.v3").length, count);
  assert.equal(s.screen.footer, undefined);
  assert.match(await s.command("footer on"), /was uninstalled\. Restart Pi without -e/);
  assert.equal(s.screen.footer, undefined);
});

test("a low screen has one row, including the context risk and a separate way into the full report", async (t) => {
  const s = await metricsSession(t, { statuses: new Map([["other", "Worker task not finished"]]) });
  await s.emit("session_start");
  Object.assign(s.screen.terminal, { rows: 10, columns: 32 });
  await s.emit("agent_start");
  await s.emit("context_with_system", { messages: [] });
  await s.emit("provider_stream_event", { data: { type: "usage_update", used: 987, size: 1000 } });
  const text = s.screen.view(32);
  assert.equal(text.split("\n").length, 1);
  assert.match(text, /98\.7%/);
  assert.match(text, /More/);
  const tap = (width, type) =>
    s.screen.footer.handleMouse({
      x: visibleWidth(text.slice(0, text.indexOf("More"))),
      y: 0,
      width,
      height: 1,
      button: "left",
      type,
    });
  assert.equal(tap(50, "press"), undefined);
  assert.deepEqual(tap(32, "press"), { handled: true, render: false });
  assert.deepEqual(tap(32, "click"), { handled: true, render: true });
  for (const [columns, rows, lines] of [
    [100, 18, 1],
    [80, 24, 3],
  ]) {
    Object.assign(s.screen.terminal, { columns, rows });
    assert.equal(s.screen.view(columns).split("\n").length, lines, columns + "×" + rows);
  }
  const overlay = await until(() => s.screen.overlay, "a reader");
  assert.match(overlay.render(32).join("\n"), /Pi Metrics/);
  overlay.handleInput("G");
  assert.match(overlay.render(32).join("\n"), /Worker task not finished/);
  overlay.handleInput("\x1b");
  assert.equal(s.screen.overlay, undefined);
});
