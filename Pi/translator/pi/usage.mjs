/** Pi Metrics lists the entries of this kind as the Translator's. */
const KIND = "translator";
const DIRECTIONS = ["input", "output", "subagent"];
const TOKENS = ["input", "output", "cacheRead", "cacheWrite"];
const amounts = (record, keys) => keys.every((key) => Number.isFinite(record?.[key]) && record[key] >= 0);

/** Pi adds up what the session says, so nothing gets there that is no amount, such as from another extension's provider. */
const reported = (usage) =>
  amounts(usage, [...TOKENS, "totalTokens"]) &&
  amounts(usage.cost, [...TOKENS, "total"]) &&
  (usage.cost.total > 0 || TOKENS.some((key) => usage[key] > 0));

/** Puts what a reply used on Pi's own bill, which the footer, `/session` and Pi Metrics read. */
export function bill(pi, { provider, model, responseModel, usage }, direction) {
  if (reported(usage)) pi.appendUsage({ kind: KIND, provider, model: responseModel ?? model, usage, note: direction });
}

function total(name, usages) {
  const sum = (amount) => usages.reduce((all, usage) => all + amount(usage), 0);
  const [input, output, read, write] = TOKENS.map((key) => sum((usage) => usage[key]).toLocaleString("en-US"));
  return `${name}: ${usages.length} ${usages.length === 1 ? "request" : "requests"} · input ${input} · output ${output} · cache read ${read}, write ${write} · $${sum(({ cost }) => cost.total).toFixed(6)}`;
}

export function usageSummary(ctx) {
  const billed = ctx.sessionManager
    .getEntries()
    .filter(({ type, kind, usage }) => type === "usage" && kind === KIND && reported(usage));
  const byDirection = DIRECTIONS.flatMap((direction) => {
    const usages = billed.flatMap(({ note, usage }) => (note === direction ? [usage] : []));
    return usages.length ? [total(direction, usages)] : [];
  });
  return [
    "Tokens and cost of translations in this session, all branches. Pi's own totals include them.",
    ...(billed.length ? byDirection : ["No translation request has reported usage yet."]),
    "A request without reported usage is missing here, which does not make it free.",
  ].join("\n");
}
