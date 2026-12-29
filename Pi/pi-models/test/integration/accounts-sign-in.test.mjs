import assert from "node:assert/strict";
import test from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import { apiKey } from "../support/accounts.mjs";
import { fakeBase, mirrorOf, openAccounts } from "../support/registered.mjs";

/** What a person enters in /login, in order. */
const entering = (...answers) => ({ signal: new AbortController().signal, prompt: async () => answers.shift() ?? "" });

/** What Pi makes of a stored credential, while the environment holds the built-in provider's variables. */
function asPi(provider, credential, variables = {}) {
  const models = createModels({
    credentials: { read: async () => credential },
    authContext: { env: async (name) => variables[name], fileExists: async () => false },
  });
  models.setProvider(provider);
  return {
    isSignedIn: async () => Boolean(await models.checkAuth(provider.id)),
    auth: async () => (await models.getAuth(provider.id))?.auth,
  };
}

test("a sign-in runs the base's own login and is reported once it succeeds", async (t) => {
  const credential = { type: "oauth", access: "synthetic-access", refresh: "synthetic-refresh", expires: 1 };
  const login = async ({ prompt }) => {
    if ((await prompt({})) === "cancel") throw new Error("cancelled");
    return credential;
  };
  const oauth = {
    name: "FakeCo",
    isSubscription: true,
    login,
    refresh: async () => credential,
    toAuth: async () => ({}),
  };
  const { provider, signedIn } = await mirrorOf(t, fakeBase({ auth: { oauth } }), {
    id: "fakeco-sub-2",
    auth: "oauth",
  });
  await assert.rejects(provider.auth.oauth.login(entering("cancel")), /cancelled/);
  assert.deepEqual(signedIn, []);
  assert.equal(await provider.auth.oauth.login(entering("ok")), credential);
  assert.deepEqual(signedIn, ["fakeco-sub-2"]);
  assert.equal(provider.auth.oauth.isSubscription, true);
});

test("of two Pis that add an account at the same moment the second is told, and the first one's sign-in stays", async (t) => {
  const { provider, signIn } = await openAccounts(t, { auth: { deepseek: apiKey("one") } });
  const { login } = provider("deepseek-api-2").auth.apiKey;
  const meanwhile = {
    signal: new AbortController().signal,
    prompt: async () => (signIn({ deepseek: apiKey("one"), "deepseek-api-2": apiKey("of the other Pi") }), "mine"),
  };
  await assert.rejects(login(meanwhile), /another Pi.*\/login/i);
  assert.deepEqual(await login(entering("instead")), apiKey("instead"), "whoever sees it signed in may replace it");
});

test("a base without a login of its own takes a single key, and only that one", async (t) => {
  const { provider, signedIn } = await mirrorOf(t, fakeBase());
  await assert.rejects(provider.auth.apiKey.login(entering("  ")), /API key is empty/);
  const own = await provider.auth.apiKey.login(entering(" synthetic-key "));
  assert.deepEqual([own, signedIn], [apiKey("synthetic-key"), ["fakeco-api-2"]]);
  const variables = { FAKECO_KEY: "ambient" };
  assert.equal((await asPi(provider, own, variables).auth()).apiKey, "synthetic-key");
  assert.equal(await asPi(provider, own, variables).isSignedIn(), true);
  assert.equal(await asPi(provider, undefined, variables).auth(), undefined);
  assert.equal(await asPi(provider, undefined, variables).isSignedIn(), false);
});

for (const [how, check] of [
  [
    "and says itself whether it is signed in",
    async ({ credential }) => credential && { type: "api_key", source: "own" },
  ],
  ["and leaves it to Pi whether it is signed in", undefined],
]) {
  test(`a base that asks for several fields ${how} keeps them all, and takes none from the environment`, async (t) => {
    const base = fakeBase({
      auth: {
        apiKey: {
          name: "FakeCo key",
          login: async ({ prompt }) => ({ ...apiKey(await prompt({})), env: { FAKECO_ACCOUNT: await prompt({}) } }),
          check,
          async resolve({ ctx, credential }) {
            const key = credential?.key ?? (await ctx.env("FAKECO_KEY"));
            const account = credential?.env?.FAKECO_ACCOUNT ?? (await ctx.env("FAKECO_ACCOUNT"));
            return key || account ? { auth: { apiKey: key, headers: { "x-account": account } } } : undefined;
          },
        },
      },
    });
    const { provider } = await mirrorOf(t, base);
    const variables = { FAKECO_KEY: "ambient-key", FAKECO_ACCOUNT: "ambient-account" };
    const credential = await provider.auth.apiKey.login(entering("synthetic-key", "acct-42"));
    assert.deepEqual(credential, { ...apiKey("synthetic-key"), env: { FAKECO_ACCOUNT: "acct-42" } });
    assert.deepEqual(await asPi(provider, credential, variables).auth(), {
      apiKey: "synthetic-key",
      headers: { "x-account": "acct-42" },
    });
    assert.equal(await asPi(provider, undefined, variables).auth(), undefined);
    assert.equal(await asPi(provider, undefined, variables).isSignedIn(), false);
    const keyless = asPi(provider, { type: "api_key", env: { FAKECO_ACCOUNT: "acct-7" } }, variables);
    assert.equal(await keyless.isSignedIn(), true);
    assert.deepEqual(await keyless.auth(), { apiKey: undefined, headers: { "x-account": "acct-7" } });
  });
}

test("a sign-in that would only work through the environment is refused, so that no dead account is saved", async (t) => {
  setEnv(t, { FAKECO_KEY: "ambient" });
  const base = fakeBase({
    auth: {
      apiKey: {
        name: "FakeCo credential chain",
        login: async () => ({ type: "api_key" }),
        async resolve({ ctx, credential }) {
          const key = credential?.key ?? (await ctx.env("FAKECO_KEY"));
          return key ? { auth: { apiKey: key } } : undefined;
        },
      },
    },
  });
  const { provider, signedIn } = await mirrorOf(t, base);
  await assert.rejects(provider.auth.apiKey.login(entering()), /needs a method that stores its own credentials/);
  assert.deepEqual(signedIn, []);
});

test("a Bedrock account pays with its own bearer token, never with the built-in one's or an AWS profile", async (t) => {
  setEnv(t, { AWS_BEARER_TOKEN_BEDROCK: "synthetic-ambient", AWS_BEDROCK_SKIP_AUTH: undefined });
  const opened = await openAccounts(t, { auth: { "amazon-bedrock": apiKey("synthetic-first") } });
  const provider = opened.provider("amazon-bedrock-api-2");
  const variables = { AWS_BEARER_TOKEN_BEDROCK: "synthetic-ambient" };
  const own = await provider.auth.apiKey.login(entering("synthetic-own"));
  assert.equal((await asPi(provider, own, variables).auth()).apiKey, "synthetic-own");
  for (const [credential, why] of [
    [{ type: "api_key", env: { AWS_PROFILE: "second" } }, /require their own bearer token/],
    [{ ...own, env: { AWS_BEDROCK_SKIP_AUTH: "1" } }, /AWS_BEDROCK_SKIP_AUTH disables/],
  ]) {
    const account = asPi(provider, credential, variables);
    assert.equal(await account.isSignedIn(), false);
    await assert.rejects(account.auth(), (error) => why.test(`${error.message} ${error.cause?.message}`));
  }
  setEnv(t, { AWS_BEDROCK_SKIP_AUTH: "1" });
  await assert.rejects(provider.auth.apiKey.login(entering("synthetic-own")), /AWS_BEDROCK_SKIP_AUTH disables/);
});
