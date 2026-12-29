import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { e2e, hasFooter, piWithMetrics, USAGE } from "../support/pi.mjs";

const RUN = "orbit.pi-metrics.activity.v3";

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
              { wait: 700 },
              { tool: "read", args: { path: "note.txt" } },
              { usage },
            ]
          : [{ wait: 250 }, { text: "All " }, { wait: 700 }, { text: "done." }, { usage }];
      },
    });
    writeFileSync(join(pi.project, "note.txt"), "A note.\n");
    const run = (prompt) => pi.run(["--mode", "json", prompt], { session: "work" });
    const { stdout, stderr } = await run("Read the note.");
    assert.equal(stderr, "");
    assert.ok(stdout.split("\n").some((line) => line && JSON.parse(line).type === "agent_end"));

    const [first, second, ...none] = pi.saved("work");
    assert.equal(none.length, 0);
    const stored = (record) => pi.session("work").find(({ id }) => id === record.reply).message;
    assert.deepEqual([stored(first).stopReason, stored(second).stopReason], ["toolUse", "stop"]);
    for (const record of [first, second]) {
      const { usage } = stored(record);
      assert.deepEqual([usage.output, usage.reasoning], [24, 4]);
      assert.equal(record.run, first.run);
      assert.equal("usage" in record, false);
      const { streamMs, decoded } = record;
      assert.ok(Number.isFinite(streamMs));
      // A busy client can receive the two chunks closer together than the loopback model sent them.
      // Durations in the session are rounded, so either outcome is possible at exactly 600 ms.
      if (decoded === null) {
        assert.ok(streamMs <= 600, `a ${streamMs} ms stream should leave 500 ms after the initial 100 ms`);
        continue;
      }
      assert.equal(decoded[1], streamMs - 100);
      assert.ok(decoded[1] >= 500);
      assert.ok(decoded[0] > 0 && decoded[0] < usage.output);
      if (record === second)
        assert.equal(
          decoded[0],
          (24 - 4) * (5 / 9),
          "the hidden reasoning and the initial four characters are excluded",
        );
    }
    assert.ok(first.ttftMs >= 75 && second.ttftMs >= 250, `${first.ttftMs}, ${second.ttftMs}`);
    const [activity, ...extra] = pi.saved("work", RUN);
    assert.deepEqual([activity.run, activity.aborted, extra.length], [first.run, false, 0]);
    assert.ok(activity.ttftMs >= first.ttftMs);
    assert.ok(activity.toolMs >= 0);
    await run("Go on.");
    const records = pi.saved("work");
    assert.equal(new Set(records.map(({ reply }) => reply)).size, 3, "one more after a resume");
    assert.deepEqual(
      records.reduce(
        ([output, input, cacheRead], r) => {
          const { usage } = stored(r);
          return [output + usage.output, input + usage.input, cacheRead + usage.cacheRead];
        },
        [0, 0, 0],
      ),
      [72, 1200, 1800],
    );
    await run("Fail.").catch(() => undefined);
    const failed = pi.saved("work").at(-1);
    assert.deepEqual([stored(failed).stopReason, failed.ttftMs, failed.decoded], ["error", null, null]);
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
      /^Pi Metrics · 1 requests · mean TTFT\(obs\) [\d.]+m?s · EFF TPS [\d.]+ tok\/s\nIN 400 · OUT 24 · CACHE R 600 W 0 · COST \$0\.000748 · HIT 60%\n$/,
    );
    const quiet = await run();
    assert.deepEqual([quiet.stderr, quiet.stdout], ["", stdout]);
    assert.equal(pi.saved("print").length, 2);
  },
);

test("killing Pi inside a script preserves the previous turn and resumes it as interrupted", e2e, async (t) => {
  const pi = await piWithMetrics(t, {
    settings: { defaultTools: ["+codemode"] },
    respond: (_, count) =>
      count === 1
        ? [
            { thinking: "plan" },
            { wait: 700 },
            { tool: "codemode", args: { code: 'return await tools.read({path:"note.txt"})' } },
            { usage: USAGE },
          ]
        : { tool: "codemode", args: { code: 'return await tools.write({path:"out.txt",content:"done"})' } },
  });
  writeFileSync(join(pi.project, "note.txt"), "A note.\n");
  const confirm = join(pi.project, "confirm.ts");
  writeFileSync(
    confirm,
    `export default function(pi) {
    pi.on("tool_call",async(event,ctx)=>{
      if (event.toolName==="write") await ctx.ui.confirm("Nested write","Approve writing the file?");
    });
  }`,
  );
  const open = () =>
    pi.terminal(t, { session: "crash", columns: 160, args: ["-e", "builtin:codemode", "-e", confirm] });
  const ui = open();
  await ui.see(hasFooter);
  ui.send("Run two scripts.");
  await ui.see("Approve writing the file?", "the second script is waiting for permission");
  const state = (key) => ui.tmux("display-message", "-p", "-t", "pi:0.0", key).trim();
  process.kill(Number(state("#{pane_pid}")), "SIGKILL");
  await until(() => state("#{pane_dead}") === "1", "Pi was stopped");
  const rows = pi.saved("crash");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].scripts[0].id, rows[0].scripts[0].starts.length], ["call-1", 1]);
  assert.equal(pi.saved("crash", RUN).length, 0);
  const [tokens, ms] = rows[0].decoded;
  const resumed = open();
  await resumed.see(
    (screen) => screen.includes("incomplete") && screen.includes(`EFF TPS ${(tokens / (ms / 1000)).toFixed(1)} tok/s`),
    "the interrupted activity's measured rate",
  );
  resumed.send("/metrics");
  await resumed.see("1 recorded requests · 1 activities");
  await resumed.exit();
  assert.deepEqual(pi.saved("crash"), rows, "reading the saved turn never repeats it");
});

test("removing the package leaves what it recorded, and Pi goes on with the session without it", e2e, async (t) => {
  const pi = await piWithMetrics(t);
  await pi.run(["-p", "First."], { session: "kept" });
  const before = readFileSync(pi.sessionFile("kept"), "utf8");
  await pi.run(["-p", "Second."], { session: "kept", installed: true });
  assert.ok(readFileSync(pi.sessionFile("kept"), "utf8").startsWith(before));
  assert.equal(pi.saved("kept").length, 1);
  assert.equal(pi.model.requests[1].messages.filter(({ role }) => role === "user").length, 2);
});
