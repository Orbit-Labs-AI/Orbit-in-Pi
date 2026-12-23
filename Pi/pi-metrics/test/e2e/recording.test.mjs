import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { e2e, piWithMetrics, USAGE } from "../support/pi.mjs";

const RUN = "orbit.pi-metrics.run.v2";

test(
  "every request of a run is measured by itself and kept with its session, and the model never sees any of it",
  e2e,
  async (t) => {
    const usage = { ...USAGE, completion_tokens_details: { reasoning_tokens: 4 } };
    const pi = await piWithMetrics(t, {
      respond(_request, count) {
        if (count === 4) throw new Error("the provider hangs up");
        // The second request reports reasoning it never streamed.
        return count === 1
          ? [
              { wait: 75 },
              { thinking: "A thought." },
              { wait: 170 },
              { tool: "read", args: { path: "note.txt" } },
              { usage },
            ]
          : [{ wait: 250 }, { text: "All " }, { wait: 170 }, { text: "done." }, { usage }];
      },
    });
    writeFileSync(join(pi.project, "note.txt"), "A note.\n");
    const run = (prompt) => pi.run(["--mode", "json", prompt], { session: "work" });
    const { stdout, stderr } = await run("Read the note.");
    assert.equal(stderr, "");
    assert.ok(stdout.split("\n").some((line) => line && JSON.parse(line).type === "agent_end"));

    const [first, second, ...none] = pi.saved("work");
    assert.equal(none.length, 0);
    for (const [record, hidden, stopReason] of [
      [first, 0, "toolUse"],
      [second, 4, "stop"],
    ]) {
      const stored = pi.session("work").find(({ id }) => id === record.messageEntryId).message;
      const { totalFromProvider: _flag, ...cost } = stored.usage.cost;
      assert.deepEqual(record.usage, { ...stored.usage, cost });
      assert.deepEqual(
        [record.stopReason, record.reasoningTokens, record.hiddenReasoningTokens],
        [stopReason, 4, hidden],
      );
      assert.equal(record.outputTps, (24 - hidden) / (record.streamMs / 1000));
      assert.ok(record.responseMs >= record.ttftMs + record.streamMs - 1);
      assert.equal(record.runId, first.runId);
    }
    assert.ok(first.ttftMs >= 75 && second.ttftMs >= 250, `${first.ttftMs}, ${second.ttftMs}`);
    assert.equal(second.firstThinkingMs, null, "nobody saw it think");
    const activity = pi.saved("work", RUN).at(-1);
    assert.deepEqual(
      [
        activity.state,
        activity.requestIds.length,
        activity.knownReasoningTokens,
        activity.tools.map((x) => x.toolName),
      ],
      ["settled", 2, 8, ["read"]],
    );
    assert.equal(activity.ttftMs, first.run.ttftMs, "the user waited once");
    assert.equal(activity.effectiveTps, 44 / ((first.streamMs + second.streamMs) / 1000));

    await run("Go on.");
    const records = pi.saved("work");
    assert.equal(new Set(records.map(({ messageEntryId }) => messageEntryId)).size, 3, "one more after a resume");
    assert.deepEqual(
      [records[2].sessionTotals.output, records[2].sessionTotals.input, records[2].sessionTotals.cacheRead],
      [72, 1200, 1800],
    );
    await run("Fail.").catch(() => undefined);
    const failed = pi.saved("work").at(-1);
    assert.deepEqual([failed.stopReason, failed.ttftMs, failed.outputTps], ["error", null, null]);
    assert.doesNotMatch(JSON.stringify(pi.model.requests), /orbit\.pi-metrics|ttftMs|sessionTotals/);
    assert.doesNotMatch(JSON.stringify([records, pi.saved("work", RUN)]), /A thought|A note|All |synthetic-local-only/);
  },
);

test(
  "a print run says what it cost on stderr when it is asked to, and its answer stays alone on stdout",
  e2e,
  async (t) => {
    const pi = await piWithMetrics(t);
    const run = (...flags) => pi.run([...flags, "-p", "Say something."], { session: "print" });
    const { stdout, stderr } = await run("--metrics-summary");
    assert.equal(stdout.trim(), Array(6).fill("Some words.").join(" "));
    assert.match(
      stderr,
      /^Pi Metrics · 1 requests · mean TTFT\(obs\) \d+ms · EFF TPS [\d.]+ tok\/s\nIN 400 · OUT 24 · CACHE R 600 W 0 · COST \$0\.000748 · HIT 60%\n$/,
    );
    const quiet = await run();
    assert.deepEqual([quiet.stderr, quiet.stdout], ["", stdout]);
    assert.equal(pi.saved("print").length, 2);
  },
);

test("removing the package leaves what it recorded, and Pi goes on with the session without it", e2e, async (t) => {
  const pi = await piWithMetrics(t);
  await pi.run(["-p", "First."], { session: "kept" });
  const before = readFileSync(pi.sessionFile("kept"), "utf8");
  await pi.run(["-p", "Second."], { session: "kept", installed: true });
  assert.ok(readFileSync(pi.sessionFile("kept"), "utf8").startsWith(before));
  assert.equal(pi.saved("kept").length, 1);
  assert.equal(pi.model.requests[1].messages.filter(({ role }) => role === "user").length, 2);
});
