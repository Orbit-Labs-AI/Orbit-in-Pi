import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { apiKey } from "../support/accounts.mjs";
import { REAL_PI, startPi } from "../support/sandbox.mjs";

const SECOND = { id: "deepseek-api-2", base: "deepseek", auth: "api_key", account: "API key 2" };
const PROVIDERS = "Select provider to configure";
const METHODS = "Select authentication method";

/** Opens /login at the providers for API keys, narrowed to DeepSeek. */
async function openLogin(ui) {
  ui.send("/login");
  await ui.see(METHODS);
  ui.key("Down", "Enter");
  await ui.see(PROVIDERS);
  ui.type("deepseek");
}

/** One dialog after the other: two quick Escapes are one key to a terminal program. */
async function closeLogin(ui) {
  for (const title of [PROVIDERS, METHODS]) {
    if (!ui.screen.includes(title)) continue;
    ui.key("Escape");
    await ui.see((view) => !view.includes(title), `${title} is closed`);
  }
}

test("a second key is added in /login, chosen in /model by its name, and signed out in /logout", REAL_PI, async (t) => {
  const pi = await startPi(t, { auth: { deepseek: apiKey("first-key") } });
  const ui = pi.terminal(t);
  await ui.see("fixture");
  await openLogin(ui);
  await ui.see(/DeepSeek ✓ stored\s+DeepSeek · API key 2 • not configured/, "the built-in account and the next one");
  ui.key("Down", "Enter");
  await ui.see(/Login to DeepSeek · API key 2/);
  ui.send("second-key");
  await ui.see(/Saved API key for DeepSeek · API key 2/);
  await until(() => existsSync(join(pi.agentDir, "pi-models/config.json")), "the saved account");
  assert.deepEqual(pi.read("pi-models/config.json").accounts.channels, [SECOND]);
  await openLogin(ui);
  await ui.see(/DeepSeek · API key 2 ✓ stored\s+DeepSeek · API key 3 • not configured/, "the one after it");
  await closeLogin(ui);

  ui.send("/model");
  await ui.see(/Only showing models from configured providers/);
  ui.type("deepseek-flash");
  await ui.see(/\[deepseek\][^]*· API key 2 \[deepseek-api-2\]/, "the accounts in order, by name");
  ui.key("Down", "Enter");
  await ui.see(/\(deepseek-api-2\)/, "the account's model in the footer");

  ui.send("/logout");
  await ui.see(/Select provider to logout/);
  ui.type("key 2");
  await ui.see((view) => !/DeepSeek ✓ configured/.test(view), "the account alone");
  ui.key("Enter");
  await ui.see(/Removed stored API key for DeepSeek · API key 2/);
  await ui.exit();
});

test("a sign-in and a sign-out from outside change /login while Pi runs", REAL_PI, async (t) => {
  const pi = await startPi(t, { auth: { deepseek: apiKey("first-key") } });
  const ui = pi.terminal(t);
  await ui.see("fixture");
  const listed = (check, what) =>
    until(
      async () => {
        await openLogin(ui);
        const view = await ui.see(/> deepseek\s+→ DeepSeek/);
        await closeLogin(ui);
        return check(view);
      },
      what,
      { timeoutMs: 15_000 },
    );
  pi.write({ "auth.json": { deepseek: apiKey("first-key"), "deepseek-api-2": apiKey("from another Pi") } });
  await listed((view) => /API key 2 ✓ stored\s+DeepSeek · API key 3 •/.test(view), "the account and the one after it");
  assert.deepEqual(pi.read("pi-models/config.json").accounts.channels, [SECOND]);
  pi.write({ "auth.json": { deepseek: apiKey("first-key") } });
  await listed((view) => /API key 2 •/.test(view) && !/API key 3/.test(view), "the account waits for its sign-in");
  await ui.exit();
});

test("a request of an account goes to its provider, and the session counts it for the account", REAL_PI, async (t) => {
  const auth = { deepseek: apiKey("first-key"), "deepseek-api-2": apiKey("second-key") };
  const pi = await startPi(t, { auth, respond: () => "Hello from the account." });
  const { baseUrl } = pi.model.provider;
  pi.write({ "models.json": { providers: { ...pi.read("models.json").providers, "deepseek-api-2": { baseUrl } } } });
  const account = ["--provider", "deepseek-api-2", "--model", "deepseek-flash"];
  const { stdout } = await pi.run([...account, "-p", "Hello"], { session: "account" });
  assert.equal(stdout.trim(), "Hello from the account.");
  assert.equal(pi.model.requests[0].model, "deepseek-flash");
  const { message } = pi.session("account").findLast((entry) => entry.message?.role === "assistant");
  assert.deepEqual([message.provider, message.model], ["deepseek-api-2", "deepseek-flash"]);
});

test("pi --list-models names the models of every account, and ends", REAL_PI, async (t) => {
  const pi = await startPi(t, { auth: { deepseek: apiKey("first-key"), "deepseek-api-2": apiKey("second-key") } });
  const { stdout } = await pi.run(["--list-models", "deepseek-flash"]);
  assert.match(stdout, /^deepseek\s+deepseek-flash\s[^]*^deepseek-api-2\s+deepseek-flash\s/m);
});
