import { randomUUID } from "node:crypto";
import { fallbackFamily } from "../shared/core.mjs";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function translationModel(ctx, config, fallback = false) {
  const model = config.model ? ctx.modelRegistry.find(config.provider, config.model) : ctx.model;
  if (!model) throw new Error("No translation model available");
  if (!fallback) return model;
  // Match the route, not just the family. A date suffix is not a minor version.
  const family = fallbackFamily(model.id),
    at = model.id.search(/opus|sonnet|haiku|fable/iu);
  const stem = (at < 0 ? "" : model.id.slice(0, at)).toLowerCase() + family;
  const version = (id) =>
    id
      .slice(stem.length)
      .match(/^[-.]?(\d+)(?:[-.](\d{1,2})(?!\d))?/u)
      ?.slice(1)
      .map((n) => Number(n ?? 0));
  const other = ctx.modelRegistry
    .getAvailable()
    .filter(
      (m) =>
        m.provider === model.provider &&
        m.api === model.api &&
        m.id.toLowerCase().startsWith(stem) &&
        !/:[a-z]+$/iu.test(m.id) &&
        version(m.id),
    )
    .sort((a, b) => {
      const [x, y] = [version(a.id), version(b.id)];
      return y[0] - x[0] || y[1] - x[1] || a.id.length - b.id.length;
    })[0];
  if (!other)
    throw new Error(
      `${model.provider}/${model.id} stopped the translation (refusal), and no ${family} model of ${model.provider} is available to ask instead`,
    );
  return other;
}

// Pi clamps upward first and omits reasoning entirely for off.
export function translationReasoning(model, level) {
  if (!model.reasoning) return undefined;
  const supported = LEVELS.filter((candidate) => {
    const mapped = model.thinkingLevelMap?.[candidate];
    return mapped !== null && (!["xhigh", "max"].includes(candidate) || mapped !== undefined);
  });
  const index = LEVELS.indexOf(level);
  const clamped = supported.includes(level)
    ? level
    : (LEVELS.slice(index + 1).find((candidate) => supported.includes(candidate)) ??
      LEVELS.slice(0, index).findLast((candidate) => supported.includes(candidate)));
  return clamped === "off" ? undefined : clamped;
}

export function translationOptions(model, config, signal) {
  return {
    signal,
    reasoning: translationReasoning(model, config.thinkingLevel),
    cacheRetention: "none",
    sessionId: randomUUID(),
    maxRetries: 0,
  };
}

// Parallel parts share a record. Preserve the fallback identity even if another part finishes later.
export function translationRequest(ctx, names, { assertCurrent, onRequest, usage, direction }) {
  return (fallback) =>
    async (context, { config, signal }) => {
      assertCurrent();
      signal.throwIfAborted();
      const model = translationModel(ctx, config, fallback);
      const options = translationOptions(model, config, signal);
      if (fallback) names.fallbackFrom ??= names.model;
      if (fallback || !names.fallbackFrom)
        [names.model, names.thinkingLevel] = [`${model.provider}/${model.id}`, options.reasoning ?? "off"];
      onRequest();
      return usage
        ? usage.complete(ctx, model, context, options, direction)
        : ctx.modelRegistry.streamSimple(model, context, options).result();
    };
}
