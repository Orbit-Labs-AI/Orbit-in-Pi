/** Credentials shaped like the ones Pi stores; never real ones. */
export const ACCESS = "ya29.synthetic-access-token-0123456789abcdef";
export const REFRESH = "1//synthetic-refresh-token-0123456789abcdef";
export const PRIVATE_KEY = "synthetic-dpop-private-scalar-0123456789abc";
export const PUBLIC_KEY = "synthetic-dpop-public-x-0123456789abcdefghij";
export const API_KEY = "sk-synthetic-api-key-0123456789abcdef";
export const BEDROCK_KEY = "synthetic-bedrock-key-0123456789";
export const SECRET_VARIABLE = "synthetic-aws-secret-access-key-0123456789";
/** What Pi stores next to them and anyone may read. */
export const OPEN = [
  PUBLIC_KEY,
  "synthetic-server-nonce-0123456789",
  "someone@example.com",
  "us-east-1-synthetic",
  "n/a",
];

export const AUTH = {
  "google-ai-ultra": {
    type: "oauth",
    access: ACCESS,
    refresh: REFRESH,
    expires: Date.UTC(2020, 0, 1),
    email: "someone@example.com",
    dpopKey: { kty: "EC", crv: "P-256", x: PUBLIC_KEY, y: PUBLIC_KEY, d: PRIVATE_KEY },
    dpopNonce: "synthetic-server-nonce-0123456789",
  },
  "deepseek-api-1": { type: "api_key", key: API_KEY },
  "amazon-bedrock": {
    type: "api_key",
    key: BEDROCK_KEY,
    env: { AWS_SECRET_ACCESS_KEY: SECRET_VARIABLE, AWS_REGION: "us-east-1-synthetic" },
  },
  "antigravity-1": { type: "oauth", access: "n/a", refresh: "n/a", expires: 9007199254740991 },
};

export const SECRETS = {
  [ACCESS]: "google-ai-ultra",
  [REFRESH]: "google-ai-ultra",
  [PRIVATE_KEY]: "google-ai-ultra",
  [API_KEY]: "deepseek-api-1",
  [BEDROCK_KEY]: "amazon-bedrock",
  [SECRET_VARIABLE]: "amazon-bedrock",
};

export const marker = (slot) => `[redacted: ${slot} credential]`;
