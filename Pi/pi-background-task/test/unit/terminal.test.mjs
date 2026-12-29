import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { endMark } from "../../src/protocol.mjs";
import { escapeFormat, logger, tmuxWord } from "../../src/terminal/quoting.ts";
import { TmuxServer } from "../../src/terminal/tmux.ts";

test("tmux takes format markers and a final semicolon as text", () => {
  assert.equal(escapeFormat("/a/#h/##/#{host}"), "/a/##h/####/##{host}");
  assert.deepEqual(["odd;", "a;b"].map(tmuxWord), ["odd\\;", "a;b"]);
});

test("the log keeps its beginning and its last 64 KiB, even when only the last write crosses the limit", (t) => {
  const dir = tempDir(t);
  const save = (name, output) => {
    writeFiles(dir, { [name]: "" });
    const file = join(dir, name);
    execFileSync("/bin/sh", ["-c", logger(file, 2048)], { input: output });
    assert.ok(existsSync(endMark(file)));
    return readFileSync(file, "utf8");
  };
  const notice = "\n[pi-background-task: output.log reached its size limit; the last 64 KiB of the output follow]\n";
  const long = `${"a".repeat(100_000)}FAIL`;
  assert.equal(save("capped's #log", long), long.slice(0, 2048) + notice + long.slice(-65536));
  const edge = `${"a".repeat(2048)}FAIL`;
  assert.equal(save("edge.log", edge), edge.slice(0, 2048) + notice + edge);
  for (const whole of ["", "abc", "a".repeat(2048)]) assert.equal(save("whole.log", whole), whole);
});

test("a server lost in the middle of a stop is rechecked, never mistaken for a missing terminal", async () => {
  for (const action of ["leader", "close"]) {
    const server = new TmuxServer("test");
    let calls = 0;
    server.run = async () => {
      calls++;
      throw new Error(calls === 1 ? "server exited unexpectedly" : "no server running on x");
    };
    assert.equal(await server.terminal("gone")[action](), undefined);
    assert.equal(calls, 2);
  }
});

test("a private tmux server", async (t) => {
  // One script for all cases: macOS examines every new program before it runs it the first time.
  const bin = tempDir(t);
  writeFiles(bin, {
    tmux: `#!/bin/sh
printf '%s\\n' "$@" >> '${bin}/argv'
[ -f '${bin}/refusal' ] && { cat '${bin}/refusal' >&2; exit 1; }
cat >> '${bin}/stdin'
`,
  });
  chmodSync(join(bin, "tmux"), 0o755);
  setEnv(t, { PATH: `${bin}:${process.env.PATH}` });
  const read = (name) => readFileSync(join(bin, name), "utf8");
  const refuse = (words) => writeFiles(bin, { refusal: words });
  const terminal = new TmuxServer("pi-bg-test").terminal("pi-session");

  await t.test("typed text goes through stdin, never on the command line, with the keys in one process", async () => {
    await terminal.send("s3cret\nnext line", ["Enter"]);
    assert.equal(read("stdin"), "s3cret\nnext line");
    assert.doesNotMatch(read("argv"), /s3cret/);
    assert.match(
      read("argv"),
      /^-f\n\/dev\/null\n-L\npi-bg-test\nload-buffer[^]*\n;\npaste-buffer[^]*\n;\nsend-keys\n-t\npi-session\nEnter\n$/,
    );
  });

  await t.test("a tmux that ends without reading a long text is an error, not the end of Pi", async () => {
    refuse("no server running on x");
    await assert.rejects(terminal.send("x".repeat(4 * 1024 * 1024), []), /no server running/);
  });

  await t.test("a terminal is gone only when tmux says so, in the words of each of its commands", async () => {
    for (const words of [
      "can't find session: pi-x",
      "can't find window: pi-x",
      "no such session: pi-x",
      "no current target",
      "no server running on /tmp/tmux-501/x",
      "error connecting to /tmp/tmux-501/x (No such file or directory)",
    ]) {
      refuse(words);
      assert.deepEqual([await terminal.exists(), await terminal.hideStatusLine()], [false, false], words);
      await terminal.close();
    }
    refuse("server exited unexpectedly");
    await assert.rejects(terminal.exists(), /tmux has-session failed: server exited unexpectedly/);
  });
});
