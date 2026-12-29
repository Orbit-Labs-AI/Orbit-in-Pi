import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLines, setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Reopening } from "../../src/app/reopening.ts";
import { REX } from "../support/pi.mjs";

for (const [now, closes] of [
  ["and the shell it left is closed", true],
  ["but not a pane in which the user has begun to work meanwhile", false],
])
  test(`a page that cannot come back after a restart of Rex says why, ${now}`, async (t) => {
    const folder = tempDir(t);
    const [program, state, log] = ["rex", "state.json", "calls.jsonl"].map((name) => join(folder, name));
    writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${REX}' "$@"\n`);
    chmodSync(program, 0o755);
    setEnv(t, { REX_BLOCK: FakeRex.PI, REX_BIN: program, FAKE_REX_STATE: state, FAKE_REX_LOG: log });
    const rex = new FakeRex();
    const place = { anchor_id: FakeRex.PI, direction: "horizontal", side: "after", ratio: 0.6 };
    const layout = { block: { label: "Viewer", options: {} } };
    const { block_ids } = rex.answer([
      "api",
      "call",
      "-s",
      FakeRex.PI,
      "session.new_split",
      JSON.stringify({ ...place, layout }),
    ]);
    const [block] = block_ids;
    const terminal = Terminal.start(t, { command: ["/bin/sh"], cwd: folder, env: process.env });
    const pid = Number(terminal.tmux("display-message", "-p", "#{pane_pid}"));
    const runs = (foreground) => {
      rex.restart({ [block]: { foreground, ancestors: [] } });
      writeFileSync(state, JSON.stringify(rex.state));
    };
    runs({ name: "sh", pid });

    const told = [];
    new Reopening({
      scope: { enabled: true, live: true, surface: { showImages: true }, notify: (message) => told.push(message) },
      saved: { left: async () => ({ stand: { place: "pane", side: "right", share: 0.4, block } }) },
      busy: () => false,
      open: async () => {
        if (!closes) runs({ name: "ssh", pid: 7 });
        throw new Error("No browser was found.");
      },
    }).drawn();

    const calls = (word) => (existsSync(log) ? readLines(log) : []).filter((args) => args.includes(word)).length;
    await until(() => calls("process") > 1 || calls("close"), "a last look at the pane, or its end");
    if (closes) await until(() => calls("close"), "the end of the empty shell");
    assert.deepEqual([told, calls("close")], [["No browser was found."], Number(closes)]);
  });
