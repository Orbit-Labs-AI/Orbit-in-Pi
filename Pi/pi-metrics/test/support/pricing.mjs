import assert from "node:assert/strict";
import { PriceCatalog } from "../../src/usage/catalog.ts";

export const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export const NO_COST = { ...FREE, total: 0 };
export const SONNET = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
export const OPUS = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 };

/** A registry with these models, none of them behind a sign-in. */
export function modelRegistry(models = [], overrides = {}) {
  return {
    getAll: () => models,
    getAvailable: () => models,
    getModelsOfType: () => [],
    find: (provider, id) => models.find((model) => model.provider === provider && model.id === id),
    isUsingOAuth: () => false,
    getProvider: () => undefined,
    ...overrides,
  };
}

/** The prices of these models, written as `{ "google/gemini-4-neon": rates }` or as whole models. */
export function catalogOf(models, overrides) {
  const list = Array.isArray(models)
    ? models
    : Object.entries(models).map(([name, cost]) => {
        const [provider, ...id] = name.split("/");
        return { provider, id: id.join("/"), cost };
      });
  return PriceCatalog.of(modelRegistry(list, overrides));
}

/** Tokens nobody has priced yet. */
export function tokens({ input = 0, output = 0, cacheRead = 0, cacheWrite = 0, ...more } = {}) {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { ...NO_COST },
    ...more,
  };
}

export function close(actual, expected, what = "amount") {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual}, expected ${expected}`);
}

let entries = 0;

/** A session entry with an id and a parent, as Pi stores it. */
export function entry(fields) {
  return { id: `entry-${++entries}`, parentId: null, timestamp: "2026-12-01T00:00:00.000Z", ...fields };
}

export const replyEntry = (message, fields = {}) =>
  entry({
    type: "message",
    message: { role: "assistant", content: [], api: "", stopReason: "stop", timestamp: 1, ...message },
    ...fields,
  });
