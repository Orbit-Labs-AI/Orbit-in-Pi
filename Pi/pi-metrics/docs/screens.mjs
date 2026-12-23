/** Real Pi screenshot for the README: node scripts/pi/figures/screenshot.mjs Pi/pi-metrics */

const TURN_1 = [
  { wait: 420 },
  {
    text: [
      "I checked `src/cache.ts`:",
      "- tool names are re-sorted on each turn",
      "- a live timestamp sits inside the system prompt",
      "Move the timestamp into the user message to keep the prefix warm.",
    ].join("\n"),
    pace: 450,
  },
  {
    usage: {
      prompt_tokens: 18400,
      completion_tokens: 240,
      total_tokens: 18640,
      prompt_tokens_details: { cached_tokens: 14200 },
    },
  },
];

const TURN_2 = [
  { wait: 360 },
  {
    text: [
      "Updated `src/cache.ts` and ran the test suite:",
      "- sorted tool declarations once at startup",
      "- moved the timestamp into user messages",
      "- 42 passed, 0 failed; cache hits rose to 91%.",
    ].join("\n"),
    pace: 480,
  },
  {
    usage: {
      prompt_tokens: 19600,
      completion_tokens: 290,
      total_tokens: 19890,
      prompt_tokens_details: { cached_tokens: 17850 },
    },
  },
];

export default [
  {
    name: "screen",
    title: "pi · /metrics pane",
    folder: "harbor",
    columns: 134,
    rows: 37,
    stillMs: 500,
    model: {
      reasoning: true,
      contextWindow: 200_000,
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    },
    respond(_req, n) {
      return n === 1 ? TURN_1 : TURN_2;
    },
    async act(ui) {
      ui.send("Why did our prompt cache hit rate drop on turn two?");
      await ui.see("keep the prefix warm");
      ui.send("Fix src/cache.ts and re-run the test suite.");
      await ui.see("cache hits rose to 91%");
      ui.send("/metrics pane open");
      await ui.see("Overview");
      await ui.see("Trajectory");
    },
  },
];
