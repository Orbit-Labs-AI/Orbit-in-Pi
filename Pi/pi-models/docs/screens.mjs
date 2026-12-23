/** Real Pi screenshot for the README: node scripts/pi/figures/screenshot.mjs Pi/pi-models */

const oauth = (access) => ({
  type: "oauth",
  access,
  refresh: `refresh-${access}`,
  expires: Date.now() + 3_600_000,
});

const apiKey = (key) => ({ type: "api_key", key });

const SUMMARY = [
  "Active accounts in this Pi profile:",
  "",
  "| Provider | Signed-in accounts | Next slot in /login |",
  "| --- | --- | --- |",
  "| Anthropic | built-in, `account 2` | `Anthropic · account 3` |",
  "| Google AI Ultra | built-in | `Google AI Ultra plan · account 2` |",
  "| Gemini Decision 1 | 2-key pool (`google`, `google-api-2`) | adds with new keys |",
  "",
  "Pick any account by name in `/model`, or open `/login` to add another.",
].join("\n");

export default [
  {
    name: "screen",
    title: "pi · /login",
    folder: "harbor",
    columns: 134,
    rows: 37,
    sandbox: {
      files: {
        "auth.json": {
          anthropic: oauth("synthetic-anthropic-1"),
          "anthropic-sub-2": oauth("synthetic-anthropic-2"),
          "openai-codex": oauth("synthetic-codex-1"),
          "google-ai-ultra": oauth("synthetic-ultra-1"),
          deepseek: apiKey("synthetic-deepseek-1"),
          "deepseek-api-2": apiKey("synthetic-deepseek-2"),
          google: apiKey("synthetic-google-1"),
          "google-api-2": apiKey("synthetic-google-2"),
        },
        "pi-models/config.json": {
          accounts: {
            channels: [
              { id: "anthropic-sub-2", base: "anthropic", auth: "oauth", account: "account 2" },
              { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "API key 2" },
              { id: "google-api-2", base: "google", auth: "api_key", account: "API key 2" },
            ],
          },
        },
      },
    },
    respond: () => SUMMARY,
    async act(ui) {
      ui.send("Which provider accounts are active right now?");
      await ui.see("Pick any account by name in /model");
      ui.send("/login");
      await ui.see("Select authentication method");
      ui.key("Enter");
      await ui.see("Anthropic · account 3");
      ui.key("Down", "Down", "Down", "Down");
      await ui.see("→ Anthropic · account 3");
    },
  },
];
