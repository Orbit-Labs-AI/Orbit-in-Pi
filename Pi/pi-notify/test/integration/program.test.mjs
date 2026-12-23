import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { plainText } from "../../src/kit/text.ts";
import { SETTINGS } from "../../src/settings.ts";
import { PROGRAM, session } from "../support/notify.mjs";

test("the command line program keeps its contract, with every call to macOS replaced", () => {
  const file = fileURLToPath(new URL("./test_pi_notify.py", import.meta.url));
  const { status, stderr } = spawnSync("python3", ["-B", file], { encoding: "utf8" });
  assert.equal(status, 0, stderr);
  assert.match(plainText(stderr), /Ran \d{2,} tests[^]*\nOK\n$/);
});

test("the program understands every choice of the settings as it is meant", async (t) => {
  const { run, calls } = await session(t);
  const plans = {};
  for (const mode of SETTINGS["alert.mode"].values) {
    await run(`set alert.mode ${mode}`);
    await run("test");
    const [program, ...words] = calls.at(-1).args;
    assert.equal(program, PROGRAM);
    // A dry run prints the plan and calls nothing.
    const plan = execFileSync("python3", ["-B", program, "--dry-run", ...words], { encoding: "utf8" });
    plans[mode] = plan.trim().replace("pi-notify dry run: ", "");
  }
  const text = "title='Pi · project', message='This is how Pi tells you that it waits.'";
  assert.deepEqual(plans, {
    banner: `banner(${text}); sound(Glass)`,
    dialog: `sound(Glass); dialog(${text}, timeout=15)`,
    both: `banner(${text}); sound(Glass); dialog(${text}, timeout=15)`,
    silent: "sound(Glass)",
  });
});

test(
  "the sounds on offer are those macOS has",
  { skip: process.platform !== "darwin" && "only macOS has them" },
  () => {
    const sounds = SETTINGS["alert.sound"].values.filter((sound) => sound !== "none");
    assert.deepEqual(
      sounds.filter((sound) => !existsSync(`/System/Library/Sounds/${sound}.aiff`)),
      [],
    );
  },
);
