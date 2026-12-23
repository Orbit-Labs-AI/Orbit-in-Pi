/** Accounts in the order a user might have typed them. */
export const CHANNELS = [
  { id: "anthropic-sub-1", base: "anthropic", auth: "oauth", account: "Claude account 1" },
  { id: "anthropic-api-1", base: "anthropic", auth: "api_key", account: "Claude account 1 API" },
  { id: "anthropic-sub-2", base: "anthropic", auth: "oauth", account: "Claude account 2" },
  { id: "anthropic-api-2", base: "anthropic", auth: "api_key", account: "Claude account 2 API" },
  { id: "openai-sub-1", base: "openai-codex", auth: "oauth", account: "ChatGPT 1" },
  { id: "openai-api-1", base: "openai", auth: "api_key", account: "OpenAI API 1" },
  { id: "google-api-1", base: "google", auth: "api_key", account: "Gemini 1" },
  { id: "google-api-2", base: "google", auth: "api_key", account: "Gemini 2" },
  { id: "kimi-sub-1", base: "kimi-coding", auth: "oauth", account: "Kimi 1" },
  { id: "kimi-api-2", base: "kimi-coding", auth: "api_key", account: "kimi-api-2" },
];

/** The same accounts as /login and /model list them. */
export const ORDERED = [
  "anthropic-sub-1",
  "anthropic-sub-2",
  "anthropic-api-1",
  "anthropic-api-2",
  "openai-sub-1",
  "openai-api-1",
  "google-api-1",
  "google-api-2",
  "kimi-sub-1",
  "kimi-api-2",
];

/** The standalone extension that registered accounts before Pi Models did. */
export const STANDALONE = `const CHANNELS = [
  { id: "anthropic-sub-1", base: "anthropic", auth: "oauth", account: "Claude 1" },
  { id: "google-api-2", base: "google", auth: "api_key", account: "Gemini 2" },
];
const OTHER_BUILTIN_NAMES: Record<string, string> = { "minimax-cn": "MiniMax API (CN)", minimax: "MiniMax API (global)" };
export default function () {}
`;

export const apiKey = (key) => ({ type: "api_key", key });

export const oauth = (access) => ({
  type: "oauth",
  access,
  refresh: `refresh-${access}`,
  expires: Date.now() + 3_600_000,
});
