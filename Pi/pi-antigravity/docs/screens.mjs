/** Real Pi screenshot for the README: node scripts/pi/figures/screenshot.mjs Pi/pi-antigravity */

const FAKE_AGY = `#!/usr/bin/env node
const args = process.argv.slice(2);
const home = process.env.HOME || "";
if (args.includes("--version")) {
  console.log("agy 1.6.2");
  process.exit(0);
}
if (args[0] === "usage") {
  const isWork = home.includes("antigravity-2");
  const now = new Date();
  const h5 = new Date(now.getTime() + 3 * 3600_000).toISOString();
  const wk = new Date(now.getTime() + 4 * 86400_000).toISOString();
  console.log(JSON.stringify({
    status: "OK",
    data: {
      groups: [
        {
          name: "Gemini 4",
          buckets: [
            { name: "Gemini 4 Neon", window: "5h", remainingFraction: isWork ? 0.964 : 0.782, resetTime: h5 },
            { name: "Gemini 4 Neon", window: "weekly", remainingFraction: isWork ? 0.981 : 0.895, resetTime: wk },
          ],
        },
        {
          name: "Orchestrator & Swarm",
          buckets: [
            { name: "Gemini 4 Carbon", window: "5h", remainingFraction: isWork ? 1.0 : 0.84, resetTime: h5 },
            { name: "Gemini 4 Carbon", window: "weekly", remainingFraction: isWork ? 0.992 : 0.914, resetTime: wk },
          ],
        },
      ],
    },
  }));
  process.exit(0);
}
if (args[0] === "models") {
  console.log(JSON.stringify({ models: [] }));
  process.exit(0);
}
process.exit(0);
`;

const REPLY =
  "Both `antigravity-1` (Personal) and `antigravity-2` (Work) are signed in with isolated homes and ready for Pi's tools. Run `/agy usage all` to check their 5-hour and weekly quotas without spending tokens.";

export default [
  {
    name: "screen",
    title: "pi · /agy usage all",
    folder: "harbor",
    columns: 134,
    rows: 32,
    sandbox: {
      programs: { agy: FAKE_AGY },
      files: {
        "auth.json": {
          "antigravity-1": { type: "oauth", access: "synthetic-agy-1", refresh: "r1", expires: Date.now() + 3_600_000 },
          "antigravity-2": { type: "oauth", access: "synthetic-agy-2", refresh: "r2", expires: Date.now() + 3_600_000 },
        },
        "pi-antigravity/config.json": {
          schema: 1,
          agy: { update: false },
          accounts: {
            list: [
              { id: "antigravity-1", label: "Personal" },
              { id: "antigravity-2", label: "Work" },
            ],
          },
        },
        "pi-antigravity/models-cache.json": {
          version: 1,
          updatedAt: Date.now(),
          models: [
            { slug: "gemini-4-neon", label: "Gemini 4 Neon", contextWindow: 1_000_000, maxOutputTokens: 65_536 },
            { slug: "gemini-4-carbon", label: "Gemini 4 Carbon", contextWindow: 1_000_000, maxOutputTokens: 65_536 },
          ],
        },
      },
    },
    respond: () => REPLY,
    async act(ui) {
      ui.send("Check which Antigravity accounts are configured in this profile.");
      await ui.see("antigravity-2");
      ui.send("/agy usage all");
      await ui.see("Antigravity Quota");
      await ui.see("antigravity-2");
    },
  },
];
