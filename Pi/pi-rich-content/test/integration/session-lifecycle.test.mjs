import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { KeybindingsManager } from "../support/field.mjs";
import { richSession } from "../support/session.mjs";
import { dark } from "../support/viewer.mjs";

test(
  "Pi's own settings count as the running Pi has them, also where its files say something else",
  { timeout: 10_000 },
  async (t) => {
    let status = "";
    const screen = { requestRender() {}, terminal: { columns: 100, rows: 60 } };
    const { errors, rich, session } = await richSession(t, tempDir(t), {
      theme: dark,
      custom: async (make) => {
        const panel = make(screen, dark, new KeybindingsManager(), () => {});
        status = strip(panel.render(100).join("\n"));
        panel.handleInput("\x1b");
      },
    });
    await rich("status");
    assert.match(status, /Pi images\s+On/);
    // What a flag or a trusted project says is written nowhere.
    session.settingsManager.applyOverrides({ terminal: { showImages: false } });
    await session.extensionRunner.emit({ type: "agent_start" });
    await rich("status");
    assert.match(status, /Pi images\s+Off/);
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
    await session.extensionRunner.emit({ type: "agent_start" });
    assert.deepEqual(errors, []);
  },
);
