import assert from "node:assert/strict";
import test from "node:test";
import { piCli } from "../../src/pi-cli.ts";

test("the running Pi can be called again however it was installed, and a program that embeds it cannot", (t) => {
  const { argv, execPath } = process;
  const run = (program, entry) => {
    process.execPath = program;
    process.argv = [program, entry];
    return piCli();
  };
  t.after(() => Object.assign(process, { argv, execPath }));
  const packed = "/opt/lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js";
  const bundled = "/opt/pi-coding-agent/dist/bundle/cli.mjs";
  for (const entry of [packed, bundled, "/usr/local/bin/pi", "C:\\npm\\pi.js"])
    assert.deepEqual(run("/usr/bin/node", entry), ["/usr/bin/node", entry]);
  assert.deepEqual(
    run("/usr/local/bin/pi", "/$bunfs/root/pi"),
    ["/usr/local/bin/pi"],
    "a single binary needs no entry",
  );
  for (const entry of ["/srv/app/server.mjs", "/srv/app/api", "/srv/my-pi/dist/cli.js", undefined])
    assert.equal(run("/usr/bin/node", entry), undefined, entry);
});
