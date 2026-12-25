// The request order is also the reply order. A byte-limited reply may cover just a prefix.
export function renderBatch(id, requests) {
  return { type: "render", id, requests };
}

export function isBatch(message) {
  return (
    message?.type === "render" &&
    Number.isSafeInteger(message.id) &&
    Array.isArray(message.requests) &&
    message.requests.length > 0
  );
}

export function answer(id, offset, results) {
  return { type: "result", id, offset, results };
}

export function resultsFor(message, id, offset, remaining) {
  if (message?.type !== "result" || message.id !== id || message.offset !== offset) return;
  const { results } = message;
  if (!Array.isArray(results) || !results.length || results.length > remaining) return;
  for (const entry of results) if (!entry || typeof entry !== "object") return;
  return results;
}
