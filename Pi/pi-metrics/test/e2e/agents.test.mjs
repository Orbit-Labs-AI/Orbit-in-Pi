import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { piProgram } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { answer, e2e, hasFooter, piWithMetrics } from "../support/pi.mjs";

const DELEGATE = fileURLToPath(new URL("../support/delegate-extension.ts", import.meta.url));
const lastUser = ({ messages }) => JSON.stringify(messages.findLast(({ role }) => role === "user"));
const hasResult = ({ messages }) => messages.at(-1).role === "tool";

test(
  "an agent that reports through the bridge has its own speed and cost, and Pi's totals stay Pi's",
  e2e,
  async (t) => {
    const pi = await piWithMetrics(t, {
      extensions: [DELEGATE],
      respond(request) {
        if (lastUser(request).includes("Help.")) return answer(8);
        return hasResult(request) ? answer(3) : [{ tool: "delegate" }];
      },
    });
    pi.env.METRICS_BRIDGE = join(pi.packages[0], "src/agent-bridge.ts");
    const ui = pi.terminal(t, { session: "work", columns: 180 });
    await ui.see(hasFooter, "the footer");
    ui.send("Ask your helper.");
    await ui.see("AGENT delegate/helper TTFT", "the agent while it answers");
    await ui.see(
      (screen) => /AGENT delegate\/helper .*complete/.test(screen) && /OUT 44/.test(screen),
      "the end of both",
    );
    const [report, ...more] = pi.saved("work", "orbit.pi-metrics.agent.v2");
    assert.equal(more.length, 0, "only the end of a request is kept");
    const { state, mode, outputTokens, inputTokens, cacheReadTokens, costUsd, reasoningStreamed } = report;
    assert.deepEqual([state, mode, outputTokens, inputTokens, cacheReadTokens], ["complete", "teamwork", 24, 400, 600]);
    assert.deepEqual([costUsd, reasoningStreamed], [0.000748, true]);
    assert.ok(report.ttftMs >= 300 && report.responseMs >= report.ttftMs + 900, JSON.stringify(report));
    assert.equal(pi.saved("work").length, 2, "Pi's own requests");
    assert.match(ui.screen, /COST \$0\.001 \(\+\$0\.001\)/);
    assert.doesNotMatch(JSON.stringify(report), /Some words|hidden thought|Help/);
    await ui.exit();
    const again = pi.terminal(t, { session: "work", columns: 180 });
    await again.see(
      (screen) => screen.includes("AGENT delegate/helper") && screen.includes("(+$0.001)"),
      "after a resume",
    );
    await again.exit();
  },
);

test("a pi -p that a command starts adds what it spent to the session it was started from", e2e, async (t) => {
  const pi = await piWithMetrics(t, {
    programs: { pi: `#!/bin/sh\nexec '${process.execPath}' '${piProgram()}' "$@"\n` },
    respond(request) {
      if (lastUser(request).includes("child")) return answer(12);
      return hasResult(request) ? answer(3) : [{ tool: "bash", args: { command: pi.childCommand } }];
    },
  });
  const quoted = pi
    .arguments({ session: "child" })
    .slice(1)
    .map((word) => `'${word}'`);
  pi.childCommand = `pi ${quoted.join(" ")} -p "Be the child."`;
  const ui = pi.terminal(t, { session: "work", columns: 180 });
  await ui.see(hasFooter, "the footer");
  ui.send("Start a run.");
  await ui.see(/COST \$0\.0\d\d \(\+\$0\.001\)/, "what the run spent");
  await ui.see(/OUT 44/, "the end");
  const [run, ...more] = pi.saved("work", "orbit.pi-metrics.linked.v1");
  assert.equal(more.length, 0);
  assert.deepEqual([run.status, run.mode, run.requests, run.tokens.output], ["complete", "print", 1, 24]);
  assert.equal(run.childSessionFile, pi.sessionFile("child"));
  ui.send("/metrics");
  await ui.see(/GRAND \$0\.0\d+ \(\+\$0\.000748 unattributed child\)/);
  await ui.exit();
});
