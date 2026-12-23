import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { nodeProgram } from "../../src/terminal/programs.ts";
import { cappedAppend, escapeFormat, shellQuote, tmuxWord } from "../../src/terminal/quoting.ts";
import { TmuxServer } from "../../src/terminal/tmux.ts";

test("text for a shell and for tmux is taken as it is", () => {
  for (const value of ["a'b", "$(rm -rf /)", '`x` \\ "y"'])
    assert.equal(execFileSync("/bin/sh", ["-c", `printf %s ${shellQuote(value)}`], { encoding: "utf8" }), value);
  assert.equal(escapeFormat("/a/#h/##/#{host}"), "/a/##h/####/##{host}");
  assert.deepEqual(["odd;", "a;b"].map(tmuxWord), ["odd\\;", "a;b"]);
});

test("saved output stops at the limit and says so; less is saved whole", (t) => {
  const dir = tempDir(t);
  const save = (name, print) => {
    const file = join(dir, name);
    execFileSync("/bin/sh", ["-c", `${print} | { ${cappedAppend(file, 2048)}; }`]);
    return readFileSync(file, "utf8");
  };
  assert.match(
    save("capped's #log", "head -c 10000 /dev/zero | tr '\\0' a"),
    /^a{512,2048}\n\[pi-background-task: output\.log reached its size limit; later output was not saved\]\n$/,
  );
  assert.equal(save("whole.log", "printf abc"), "abc");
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

test("tasks run with the Node on PATH once an upgrade deleted the one Pi runs on", (t) => {
  const bin = tempDir(t);
  writeFiles(bin, { node: "#!/bin/sh\n" });
  chmodSync(join(bin, "node"), 0o755);
  assert.equal(nodeProgram(process.execPath, bin), process.execPath);
  assert.equal(nodeProgram("/opt/homebrew/Cellar/node/1.0.0/bin/node", `/missing:${bin}`), join(bin, "node"));
  assert.equal(nodeProgram("/gone/node", "/missing"), "/gone/node", "nothing better: tmux names the problem");
});
