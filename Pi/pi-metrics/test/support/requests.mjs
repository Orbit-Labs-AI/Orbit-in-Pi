import { requestRecord } from "../../src/requests/record.ts";
import { RequestMeter } from "../../src/requests/request-meter.ts";
import { emptyTotals } from "../../src/usage/totals.ts";
import { catalogOf, tokens } from "./pricing.mjs";

/** A clock that stands still until the test moves it. */
export function handClock() {
  const clock = { time: 0, now: () => clock.time, date: () => new Date(clock.time).toISOString() };
  return clock;
}

/** A request that streamed these events: `[time, type, delta]`, and `[time]` for its end. */
export function streamed(events, options = {}) {
  const clock = handClock();
  const meter = new RequestMeter({ clock, ...options });
  for (const [time, type, delta = ""] of events) {
    clock.time = time;
    if (type) meter.observe(type, delta);
    else meter.finish();
    // Drawing it meanwhile changes nothing.
    meter.view();
  }
  return { meter, clock };
}

/** 800 ms to the first thought, 200 more to the first word, and done after 1.8 s. */
export const REPLY = [[800, "thinking_delta", "abcd"], [1000, "text_delta", "moretext"], [1800]];

/** The record of a request that streamed these events and reported this output. */
export function recordOf(events = REPLY, { id = "a", output = 100, reasoning = 40, identity, ...message } = {}) {
  return requestRecord({
    measured: Array.isArray(events) ? streamed(events).meter.view(true) : events,
    message: {
      role: "assistant",
      provider: "fixture",
      model: "model",
      api: "openai-completions",
      content: [{ type: "text", text: "a private answer" }],
      usage: tokens({
        input: 200,
        output,
        cacheRead: 300,
        cacheWrite: 20,
        ...(reasoning === null ? {} : { reasoning }),
      }),
      stopReason: "stop",
      timestamp: 1,
      durationMs: 1500,
      ...message,
    },
    messageEntryId: id,
    identity: { requestId: id, runId: null, requestIndex: 1, requestStartOffsetMs: null, ...identity },
    context: { tokens: 750, contextWindow: 2000, percent: 37.5 },
    totals: emptyTotals(),
    catalog: catalogOf([]),
  });
}
