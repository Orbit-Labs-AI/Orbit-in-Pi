import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fallbackFamily } from "../shared/core.mjs";
import { bill } from "./usage.mjs";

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

/**
 * Calls the translating model as Pi calls its own: the same thinking levels, the same patience with a provider that is
 * busy or drops the line, the same bill. The functions come from Pi, which only its entry can import.
 */
export function createModelCalls(pi, { clampThinkingLevel, retryAssistantCall, retryPolicy }) {
  const open = new Set();
  return {
    thinkingLevel: clampThinkingLevel,
    /** Resolves once cancelled requests have said what they used. A provider that does not react costs a second at most. */
    ended: () => Promise.race([Promise.allSettled(open), delay(1000, undefined, { ref: false })]),
    /** What the core needs for one text. Its parts run side by side and share `names`. */
    completion(ctx, names, { assertCurrent, onRequest, onRetry, direction }) {
      const ask =
        (fallback) =>
        async (context, { config, signal }) => {
          assertCurrent();
          const model = translationModel(ctx, config, fallback);
          const thinking = clampThinkingLevel(model, config.thinkingLevel);
          // Preserve the fallback identity even if another part finishes later.
          if (fallback) names.fallbackFrom ??= names.model;
          if (fallback || !names.fallbackFrom)
            [names.model, names.thinkingLevel] = [`${model.provider}/${model.id}`, thinking];
          onRequest();
          const request = async () => {
            const reply = await ctx.modelRegistry
              .streamSimple(model, context, {
                signal,
                reasoning: thinking === "off" ? undefined : thinking,
                cacheRetention: "none",
                sessionId: randomUUID(),
                maxRetries: 0,
              })
              .result();
            bill(pi, reply, direction);
            return reply;
          };
          const reply = request();
          open.add(reply);
          try {
            return await reply;
          } finally {
            open.delete(reply);
          }
        };
      return {
        complete: ask(false),
        fallback: ask(true),
        repeat: (attempt, signal) =>
          retryAssistantCall(attempt, retryPolicy(), signal, {
            onRetryScheduled: (retry, retries, delayMs) => onRetry?.({ retry, retries, delayMs }),
          }),
      };
    },
  };
}
