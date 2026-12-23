import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { apiKey } from "../support/accounts.mjs";
import { REAL_PI, startPi, TOOL } from "../support/sandbox.mjs";

test(
  "pi --pi-models-uninstall asks, then leaves nothing of the package and its accounts, and everything else",
  REAL_PI,
  async (t) => {
    const pi = await startPi(t, {
      tools: [],
      auth: { deepseek: apiKey("first-key"), "deepseek-api-2": apiKey("second-key") },
      settings: {
        enabledModels: ["deepseek-api-2/deepseek-flash", "loopback/fixture"],
        defaultProvider: "deepseek-api-2",
        defaultModel: "deepseek-flash",
      },
      providers: { "deepseek-api-2": { baseUrl: "http://127.0.0.1:1" } },
    });
    await pi.cli(["install", packedTool(TOOL)]);
    const declined = pi.terminal(t, { installed: true, args: ["--pi-models-uninstall"] });
    await declined.see(/Uninstall Pi Models\?/);
    declined.key("Down", "Enter");
    await declined.see((view) => !view.includes("Uninstall Pi Models?"), "the question is gone");
    declined.send("/login");
    await declined.see(/Select authentication method/, "a session that goes on as usual");
    declined.key("Escape");
    await declined.see((view) => !view.includes("Select authentication method"), "the dialog is closed");
    await declined.exit();
    assert.ok(existsSync(join(pi.agentDir, "pi-models/config.json")));

    const ui = pi.terminal(t, { installed: true, args: ["--pi-models-uninstall"] });
    await ui.see(/Sign out deepseek-api-2/);
    ui.key("Enter");
    await ui.see(/Pi Models was removed\. Restart Pi to unload it/);
    await ui.exit();
    assert.equal(existsSync(join(pi.agentDir, "pi-models")), false);
    assert.deepEqual(pi.read("auth.json"), { deepseek: apiKey("first-key") });
    assert.deepEqual(Object.keys(pi.read("models.json").providers), ["loopback"]);
    const { packages = [], enabledModels, defaultProvider, defaultModel } = pi.settings;
    assert.deepEqual([packages, enabledModels], [[], ["loopback/fixture"]]);
    assert.deepEqual(
      [defaultProvider, defaultModel],
      ["loopback", "fixture"],
      "the default moved to a model that is left",
    );
  },
);
