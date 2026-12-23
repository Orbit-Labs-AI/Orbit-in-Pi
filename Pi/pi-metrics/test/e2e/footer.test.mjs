import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { answer, e2e, hasFooter, piWithMetrics, USAGE } from "../support/pi.mjs";

const STATUS = fileURLToPath(new URL("../support/status-extension.ts", import.meta.url));
const withStatus = (t, options) => piWithMetrics(t, { ...options, extensions: [STATUS] });
const row = (screen, text) => screen.split("\n").find((line) => line.includes(text)) ?? "";

test(
  "the footer follows a reply as it streams, folds with a click, and holds its height in a narrow terminal",
  e2e,
  async (t) => {
    const pi = await withStatus(t, { respond: () => answer(12, { before: 600 }) });
    const ui = pi.terminal(t, { session: "work", rows: 32 });
    const start = await ui.see(
      (screen) => hasFooter(screen) && screen.includes("Other extension active"),
      "the footer",
    );
    assert.doesNotMatch(start, /LSP: idle/, "an idle status is not shown");
    ui.send("Say something.");
    assert.doesNotMatch(await ui.see(/◷ TTFT …/, "the wait for the first token"), /OBS TPS/);
    await ui.see(/OBS TPS ≈[\d.]+ tok\/s/, "the live rate");
    await ui.see(/EFF TPS [\d.]+ tok\/s +↗ IN 400 +↙ OUT 24/, "what the provider counted");
    const [record] = pi.saved("work");
    assert.deepEqual([record.usage.output, record.reasoningTokens, record.charactersByKind.thinking], [24, 16, 17]);

    const rate = `TPS ${record.run.effectiveTps.toFixed(1)}`;
    ui.clickOn("[▾ Collapse]");
    const folded = await ui.see((screen) => screen.includes("[▸ Expand]") && !hasFooter(screen), "one row");
    assert.match(row(folded, "[▸ Expand]"), /TTFT \d+ms .*Other extension active/);
    assert.ok(row(folded, "[▸ Expand]").includes(rate));
    ui.resize(60, 32);
    await ui.see((screen) => row(screen, "[▸]").includes(rate), "the rate in a narrow terminal");
    ui.clickOn("[▸]");
    await ui.see((screen) => hasFooter(screen) && /… \+\d/.test(screen), "three rows, and how many groups are missing");
    await ui.exit();
  },
);

test("a slow answer and an abort keep the last rate, and a resumed session has it back", e2e, async (t) => {
  const pause = [
    { wait: 200 },
    "First. ",
    "First. ",
    { wait: 2600 },
    "Then. ",
    { wait: 100 },
    "Then. ",
    { usage: USAGE },
  ];
  const replies = [answer(), pause, answer(80)];
  const pi = await piWithMetrics(t, { respond: (_request, count) => replies[count - 1] });
  const ui = pi.terminal(t, { session: "work" });
  await ui.see(hasFooter, "the footer");
  ui.send("One.");
  await ui.see(/OUT 24/);
  const last = `EFF TPS ${pi.saved("work")[0].run.effectiveTps.toFixed(1)} tok/s · last`;
  ui.send("Two.");
  await ui.see((screen) => screen.includes(last) && !screen.includes("OBS TPS"), "the last rate while it waits");
  await ui.see((screen) => screen.includes(last) && screen.includes("OBS TPS"), "and while the text comes");
  await ui.see((screen) => screen.includes(last) && !screen.includes("OBS TPS"), "no live rate of a silent stream");
  await ui.see("OUT 48");
  const next = `EFF TPS ${pi.saved("work")[1].run.effectiveTps.toFixed(1)} tok/s`;
  ui.send("Three.");
  await ui.see("OBS TPS");
  ui.key("Escape");
  await ui.see((screen) => screen.includes("· aborted") && screen.includes(`${next} · last`), "the abort");
  const aborted = pi.saved("work")[2];
  assert.deepEqual([aborted.stopReason, aborted.outputTps], ["aborted", null]);
  await ui.exit();

  const again = pi.terminal(t, { session: "work" });
  await again.see((screen) => screen.includes("· aborted") && screen.includes(`${next} · last`), "after a resume");
  again.send("/metrics");
  await again.see(/active branch: 3 recorded requests[^]*Native usage · whole session/);
  assert.deepEqual([pi.saved("work").length, pi.model.requests.length], [3, 3], "reading adds nothing");
  await again.exit();
});

test("the details open in Pi's editor, and what is typed there goes nowhere", e2e, async (t) => {
  const pi = await withStatus(t);
  const ui = pi.terminal(t, { session: "work" });
  await ui.see(hasFooter, "the footer");
  for (const key of ["Escape", "Enter"]) {
    ui.send("/metrics details");
    await ui.see(/Pi Metrics · details[^]*LSP: idle \(hidden when idle\)/);
    ui.type("TYPED INTO THE DETAILS");
    ui.key(key);
    await ui.see((screen) => !screen.includes("Pi Metrics · details") && hasFooter(screen), "back in the prompt");
  }
  const session = pi.sessionFile("work");
  assert.doesNotMatch(existsSync(session) ? readFileSync(session, "utf8") : "", /TYPED/);
  assert.equal(pi.model.requests.length, 0);
  await ui.exit();
});

test(
  "without its footer the metrics are recorded all the same, and /reload keeps to the flag Pi was started with",
  e2e,
  async (t) => {
    const pi = await withStatus(t);
    const ui = pi.terminal(t, { session: "work", args: ["--metrics-no-footer"] });
    const native = (screen) => screen.includes("Other extension active") && !hasFooter(screen);
    await ui.see(native, "Pi's own footer");
    ui.send("Say something.");
    await ui.see((screen) => native(screen) && pi.saved("work").length === 1, "the record");
    ui.send("/metrics footer on");
    await ui.see(hasFooter, "the footer after all");
    ui.send("/reload");
    await ui.see(native, "Pi's own footer after a reload");
    await ui.exit();
  },
);

test("in the regular terminal a key folds the footer, and Pi loads changed code with /reload", e2e, async (t) => {
  const pi = await piWithMetrics(t, { config: { keys: { footer: "alt+m" } } });
  const ui = pi.terminal(t, { session: "work", mode: "regular", columns: 120 });
  await ui.see(hasFooter, "the footer");
  ui.type("\x1bm");
  await ui.see((screen) => screen.includes("[▸ Expand]") && !hasFooter(screen), "one row");
  ui.type("\x1bm");
  await ui.see((screen) => screen.includes("[▾ Collapse]") && hasFooter(screen), "three rows");
  const chips = join(pi.packages[0], "src/footer/footer-values.ts");
  const source = readFileSync(chips, "utf8");
  t.after(() => writeFileSync(chips, source));
  writeFileSync(chips, source.replace('"TTFT", ', '"FIRST", '));
  ui.send("/reload");
  await ui.see(/◷ FIRST/, "a module behind the entry was loaded again");
  await ui.exit();
});
