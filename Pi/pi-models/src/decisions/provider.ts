import { createProvider, type ApiKeyAuth, type AuthContext, type Provider } from "@earendil-works/pi-ai";
import { askForKey } from "../host/key-prompt.ts";
import { PROVIDER_ID } from "../identity.ts";
import { lazy } from "../kit/lazy.ts";
import type { DecisionsClient } from "./client.ts";
import type { KeyPool } from "./key-pool.ts";
const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const VARIABLE = "GEMINI_API_KEY";
const clientModule = lazy(() => import("./client.ts"));

type Refresh = (ownKey?: string) => Promise<void>;

function pooledKeys(pool: KeyPool, refresh: Refresh): ApiKeyAuth {
  const find = async (ctx: AuthContext): Promise<{ key: string; source: string } | undefined> => {
    const [first, ...others] = pool.keys;
    if (first) {
      const source = others.length ? `${others.length + 1} Gemini API keys in auth.json` : `auth.json ${first.id}`;
      return { key: first.key, source };
    }
    const key = (await ctx.env(VARIABLE))?.trim();
    return key ? { key, source: VARIABLE } : undefined;
  };
  return {
    name: "Gemini API key (pooled)",
    login: (interaction) => askForKey(interaction, "Gemini API key for Google Decisions"),
    async check({ ctx, credential }) {
      if (credential?.key) return { type: "api_key", source: `auth.json ${PROVIDER_ID}` };
      let found = await find(ctx);
      // This is no request yet, so commands run only when nothing else makes the model available.
      if (!found && pool.hasCommands) {
        await refresh();
        found = await find(ctx);
      }
      return found && { type: "api_key", source: found.source };
    },
    async resolve({ ctx, credential }) {
      await refresh(credential?.key);
      const found = await find(ctx);
      return found && { auth: { apiKey: found.key }, source: found.source };
    },
  };
}

export function decisionsProvider(pool: KeyPool, timeoutMs: () => number, refresh: Refresh): Provider {
  let client: Promise<DecisionsClient> | undefined;
  return createProvider({
    id: PROVIDER_ID,
    name: "Google Decisions",
    baseUrl: BASE_URL,
    auth: { apiKey: pooledKeys(pool, refresh) },
    models: [
      {
        type: "classifier",
        id: "gemini-decision-1",
        name: "Gemini Decision 1",
        api: PROVIDER_ID,
        provider: PROVIDER_ID,
        baseUrl: BASE_URL,
        input: ["text", "image"],
        cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 262_144,
      },
    ],
    classifiers: {
      [PROVIDER_ID]: {
        async classify(...request) {
          client ??= clientModule().then(({ DecisionsClient }) => new DecisionsClient(pool, timeoutMs, BASE_URL));
          return (await client).classify(...request);
        },
      },
    },
  });
}
