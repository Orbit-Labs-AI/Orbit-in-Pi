import "../../../../scripts/pi/register.mjs";
import { createModelCalls } from "../../pi/model.mjs";

const { clampThinkingLevel, retryAssistantCall } = await import("@earendil-works/pi-ai");

/** The calls as Pi's entry makes them, for a test with a stand-in for Pi. Failed attempts repeat as `retry` says. */
export const modelCalls = (pi = {}, retry = { enabled: false }) =>
  createModelCalls(
    { appendUsage: (record) => pi.appendUsage?.(record) },
    { clampThinkingLevel, retryAssistantCall, retryPolicy: () => ({ maxRetries: 3, baseDelayMs: 1, ...retry }) },
  );
