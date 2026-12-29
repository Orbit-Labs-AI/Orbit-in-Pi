import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { answer, e2e, hasFooter, piWithMetrics, USAGE } from "../support/pi.mjs";

const speed = ({ decoded: [tokens, ms] }) => (tokens / (ms / 1000)).toFixed(1);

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
    const done = await ui.see(/↗ IN 400 +↙ OUT 24/, "what the provider counted");
    const [record] = pi.saved("work");
    const { usage } = pi.session("work").find((entry) => entry.id === record.reply).message;
    assert.deepEqual([usage.output, usage.reasoning], [24, 16]);
    if (record.decoded === null) {
      const { ttftMs, streamMs } = record;
      assert.ok(
        Number.isFinite(streamMs) && (streamMs <= 600 || (ttftMs >= streamMs && usage.reasoning > usage.output / 2)),
        "only a short or buffered stream has no rate: " + JSON.stringify({ ttftMs, streamMs }),
      );
    } else {
      assert.equal(record.decoded[0], 24 * (144 / 161));
    }
    const rate = record.decoded === null ? "TPS —" : `TPS ${speed(record)}`;
    assert.ok(done.includes(`EFF ${rate}`), done);
    ui.clickOn("[▾ Collapse]");
    const folded = await ui.see((screen) => screen.includes("[▸ Expand]") && !hasFooter(screen), "one row");
    assert.match(row(folded, "[▸ Expand]"), /TTFT [\d.]+m?s .*Other extension active/);
    assert.ok(row(folded, "[▸ Expand]").includes(rate));
    ui.resize(60, 32);
    await ui.see((screen) => row(screen, "[▸]").includes(rate), "the rate in a narrow terminal");
    ui.clickOn("[▸]");
    await ui.see(
      (screen) => hasFooter(screen) && /More \d/.test(screen),
      "three rows, and how many groups are missing",
    );
    ui.clickOn("More");
    await ui.see(/Pi Metrics · details[^]*Performance/);
    ui.key("End");
    await ui.see(/LSP: idle \(hidden when idle\)/);
    ui.key("Escape");
    await ui.see(
      (screen) => !screen.includes("Pi Metrics · details") && hasFooter(screen),
      "the details close and leave the footer",
    );
    await ui.exit();
  },
);

test("a slow answer and an abort keep the last rate, and a resumed session has it back", e2e, async (t) => {
  const pause = [
    { wait: 200 },
    "First. ",
    { wait: 700 },
    "First. ",
    { wait: 2600 },
    "Then. ",
    { wait: 100 },
    "Then. ",
    { usage: USAGE },
  ];
  // This test needs a previous rate. A long wait on a busy host must not look like buffered reasoning.
  const measured = answer(12, { usage: { ...USAGE, completion_tokens_details: { reasoning_tokens: 4 } } });
  const replies = [measured, pause, answer(80)];
  const pi = await piWithMetrics(t, { respond: (_request, count) => replies[count - 1] });
  const ui = pi.terminal(t, { session: "work" });
  await ui.see(hasFooter, "the footer");
  ui.send("One.");
  await ui.see(/OUT 24/);
  const last = `EFF TPS ${speed(pi.saved("work")[0])} tok/s · last`;
  ui.send("Two.");
  await ui.see((screen) => screen.includes(last) && !screen.includes("OBS TPS"), "the last rate while it waits");
  await ui.see((screen) => screen.includes(last) && screen.includes("OBS TPS"), "and while the text comes");
  await ui.see((screen) => screen.includes(last) && !screen.includes("OBS TPS"), "no live rate of a silent stream");
  await ui.see("OUT 48");
  const next = `EFF TPS ${speed(pi.saved("work")[1])} tok/s`;
  ui.send("Three.");
  await ui.see("OBS TPS");
  ui.key("Escape");
  await ui.see((screen) => screen.includes("· aborted") && screen.includes(`${next} · last`), "the abort");
  const aborted = pi.saved("work")[2];
  assert.equal(aborted.decoded, null);
  assert.equal(pi.session("work").find((entry) => entry.id === aborted.reply).message.stopReason, "aborted");
  await ui.exit();

  const again = pi.terminal(t, { session: "work" });
  await again.see((screen) => screen.includes("· aborted") && screen.includes(`${next} · last`), "after a resume");
  again.send("/metrics");
  await again.see(/active branch: 3 recorded requests[^]*Native usage · whole session/);
  assert.deepEqual([pi.saved("work").length, pi.model.requests.length], [3, 3], "reading adds nothing");
  await again.exit();
});

test("the details open at the first figure, can be read to the last status, and take no input", e2e, async (t) => {
  const pi = await withStatus(t);
  const ui = pi.terminal(t, { session: "work" });
  await ui.see(hasFooter, "the footer");
  for (const key of ["Escape", "q"]) {
    ui.send("/metrics details");
    await ui.see(/Pi Metrics · details[^]*Performance/);
    ui.key("End");
    await ui.see(/LSP: idle \(hidden when idle\)/);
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
  const dist = join(pi.packages[0], "dist");
  for (const name of readdirSync(dist)) {
    const file = join(dist, name);
    const source = readFileSync(file, "utf8");
    const changed = source.replaceAll('"TTFT"', '"FIRST"');
    if (changed === source) continue;
    t.after(() => writeFileSync(file, source));
    writeFileSync(file, changed);
  }
  ui.send("/reload");
  await ui.see(/◷ FIRST/, "a module behind the entry was loaded again");
  await ui.exit();
});
