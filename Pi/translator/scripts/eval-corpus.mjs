#!/usr/bin/env node
import { completeWithPi } from "../pi/backend.mjs";
// Opt-in live evaluation: runs the hard-prompt corpus through a REAL translator
// model and reports completion/literal integrity, not language quality. It makes
// paid calls, so it never runs in `npm test`. The model is Pi's (tool-less, as for
// Claude's optional Pi backend): its configured default, or --provider/--model.
//
//   node scripts/eval-corpus.mjs [--provider P --model M] [--thinking low] [--only id,id]
import { translateOutput, translatePrompt, validateConfig } from "../shared/core.mjs";
import { splitLiterals } from "../shared/literals.mjs";
import { INPUT_CASES, OUTPUT_CASES } from "../test/fixtures/hard-prompts.mjs";

export async function evaluateCorpus({
  input = INPUT_CASES,
  output = OUTPUT_CASES,
  complete,
  log = console.log,
  args = [],
}) {
  const option = (name) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const only = option("only")?.split(",");
  const config = validateConfig({
    cacheEnabled: false,
    outputEnabled: true,
    timeoutMs: 120000,
    provider: option("provider") ?? null,
    model: option("model") ?? null,
    thinkingLevel: option("thinking") ?? "low",
  });
  const counts = { PASS: 0, FAIL: 0, SKIP: 0 };
  for (const [direction, cases, translate, target] of [
    ["input", input, translatePrompt, "english"],
    ["output", output, translateOutput, "chinese"],
  ]) {
    for (const item of cases.filter((entry) => !only || only.includes(entry.id))) {
      let calls = 0;
      const started = Date.now();
      const result = await translate(item.source, {
        config,
        complete: (context, options) => {
          calls++;
          return complete(context, options);
        },
      });
      const literals = splitLiterals(item.source)
        .filter((part) => part.literal)
        .map((part) => part.text);
      const kept = result.text !== undefined && literals.every((value) => result.text.includes(value));
      const status = result.status === "skipped" ? "SKIP" : result.status === "translated" && kept ? "PASS" : "FAIL";
      counts[status]++;
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      log(
        `${status} ${direction} ${item.id} · ${calls} call(s) · ${seconds}s${result.error ? ` · ${result.error}` : ""}`,
      );
      if (status !== "SKIP" && result.text !== undefined && result.text !== item[target])
        log(`  got:       ${JSON.stringify(result.text)}\n  reference: ${JSON.stringify(item[target])}`);
    }
  }
  log(`\n${counts.PASS} completed with source literals intact, ${counts.FAIL} failed, ${counts.SKIP} skipped.`);
  log("Reference differences are informational; no language review or repair call runs.");
  return counts;
}

if (import.meta.main) {
  const counts = await evaluateCorpus({ complete: completeWithPi, args: process.argv.slice(2) });
  process.exitCode = counts.PASS && !counts.FAIL && !counts.SKIP ? 0 : 1;
}
