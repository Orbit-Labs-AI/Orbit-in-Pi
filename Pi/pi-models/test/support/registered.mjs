import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { Accounts } from "../../src/accounts/accounts.ts";
import { Alias } from "../../src/accounts/alias.ts";
import { Catalogs } from "../../src/accounts/catalog.ts";
import { mirrorProvider } from "../../src/accounts/mirror.ts";
import { AuthFile } from "../../src/host/auth-file.ts";
import { openSettings } from "../../src/settings.ts";

/** The accounts over an agent folder, with what they register in place of Pi: `log` is `+id` and `-id` in order. */
export async function openAccounts(t, { channels = [], labels = {}, auth = {}, ...files } = {}) {
  const agentDir = writeFiles(tempDir(t), {
    "pi-models/config.json": { schema: 1, accounts: { channels, labels } },
    "auth.json": auth,
    ...files,
  });
  const log = [];
  const { pi, providers } = recordingPi();
  for (const [method, sign] of [
    ["set", "+"],
    ["delete", "-"],
  ]) {
    const apply = providers[method].bind(providers);
    t.mock.method(providers, method, (id, ...args) => {
      log.push(sign + id);
      return apply(id, ...args);
    });
  }
  const accounts = new Accounts(pi, agentDir, new AuthFile(agentDir), openSettings(agentDir));
  cleanUp(t, () => accounts.dispose());
  await accounts.apply();
  return {
    agentDir,
    accounts,
    log,
    signIn: (slots) => writeFiles(agentDir, { "auth.json": slots }),
    provider: (id) => providers.get(id),
    model: (id, model) =>
      providers
        .get(id)
        .getModels()
        .find((item) => item.id === model),
  };
}

/** One account of a base the test makes up; `signedIn` holds the ids that reported a sign-in. */
export async function mirrorOf(t, base, { id = `${base.id}-api-2`, auth = "api_key", siblings = [id] } = {}) {
  const channel = { id, base: base.id, auth, account: "Second" };
  const alias = new Alias(id, base.id, () => siblings);
  const catalog = await new Catalogs(tempDir(t), () => siblings).open(base, alias);
  const signedIn = [];
  const parts = { channel, name: "Second", rank: 0, alias, catalog, signedIn: () => void signedIn.push(id) };
  return { provider: mirrorProvider(base, parts), signedIn };
}

/** A built-in provider that answers nothing by itself. */
export function fakeBase(overrides = {}) {
  const unused = () => {
    throw new Error("unused");
  };
  return {
    id: "fakeco",
    name: "FakeCo",
    baseUrl: "http://127.0.0.1:1",
    auth: { apiKey: { name: "FakeCo key", resolve: async () => undefined } },
    getModels: () => [],
    stream: unused,
    streamSimple: unused,
    ...overrides,
  };
}
