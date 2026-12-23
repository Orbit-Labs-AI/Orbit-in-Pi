import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectTerminalSetup } from "../../src/setup/setup.ts";

const HOME = "/workspace/Setup Test";
const GUIDE = "https://ghostty.org/docs/install/binary";
const BREW = "/opt/homebrew/bin/brew";
const GHOSTTY = "/Applications/Ghostty.app/Contents/MacOS/ghostty";
const KITTY = "/Applications/kitty.app/Contents/MacOS/kitty";

async function inspect({ files = [], isExecutable, ...options } = {}) {
  const available = new Set(files);
  const calls = [];
  const setup = await inspectTerminalSetup({
    platform: "darwin",
    env: {},
    home: HOME,
    ...options,
    isExecutable: async (path) => {
      calls.push(path);
      return isExecutable ? isExecutable(path) : available.has(path);
    },
  });
  return { setup, calls };
}

function noInstall(setup) {
  assert.equal(Object.hasOwn(setup, "install"), false);
}

function recipe(setup, command = BREW) {
  assert.deepEqual(setup.install, { command, args: ["install", "--cask", "ghostty"] });
  assert.equal(setup.brew, command);
  assert.match(setup.guidance.join("\n"), /optional.*explicit consent/u);
  assert.match(setup.guidance.join("\n"), /official signed DMG/u);
}

test("Ghostty and Kitty app bundles suppress installation without PATH", async () => {
  for (const [name, bundle, binary] of [
    ["Ghostty", "Ghostty.app", "ghostty"],
    ["Kitty", "kitty.app", "kitty"],
    ["Kitty", "Kitty.app", "kitty"],
  ]) {
    for (const root of ["/Applications", `${HOME}/Applications`]) {
      const path = `${root}/${bundle}/Contents/MacOS/${binary}`;
      const { setup, calls } = await inspect({
        files: [path, BREW],
        env: { TERM_PROGRAM: "Apple_Terminal" },
      });
      assert.deepEqual(setup.terminals, [{ name, path }]);
      assert.equal(setup.usingCapableTerminal, false);
      assert.ok(calls.includes(path));
      noInstall(setup);
      assert.match(setup.reason, /already installed/u);
      assert.match(setup.guidance.join("\n"), /Apple Terminal cannot.*does not change it/u);
      assert.match(setup.guidance.join("\n"), /Open Ghostty or Kitty yourself.*pi --continue/u);
    }
  }
});

test("both terminals are reported once, with PATH taking precedence over bundles", async () => {
  const { setup, calls } = await inspect({
    env: { PATH: "/tools:/tools/:/tools/./:/later" },
    files: ["/tools/ghostty", "/tools/kitty", "/later/ghostty", GHOSTTY, KITTY, BREW],
  });
  assert.deepEqual(setup.terminals, [
    { name: "Ghostty", path: "/tools/ghostty" },
    { name: "Kitty", path: "/tools/kitty" },
  ]);
  noInstall(setup);
  assert.equal(setup.usingCapableTerminal, false);
  assert.equal(calls.includes(GHOSTTY), false);
  assert.equal(calls.includes(KITTY), false);
  assert.equal(calls.includes("/later/ghostty"), false);
  assert.equal(new Set(calls).size, calls.length);
});

test("bundle directories alone are not executable candidates", async () => {
  const directories = ["/Applications/Ghostty.app", "/Applications/kitty.app", "/usr/local/bin"];
  const { setup, calls } = await inspect({ files: directories });
  assert.deepEqual(setup.terminals, []);
  assert.equal(setup.brew, undefined);
  noInstall(setup);
  assert.ok(directories.every((path) => !calls.includes(path)));
});

test("absolute PATH entries with spaces and shell punctuation remain literal paths", async () => {
  const directory = "/opt/Package Tools $literal;`not-a-command`/bin";
  const { setup, calls } = await inspect({
    env: { PATH: `${directory}:/fallback` },
    files: [`${directory}/brew`, BREW],
  });
  recipe(setup, `${directory}/brew`);
  assert.ok(calls.includes(`${directory}/ghostty`));
  assert.ok(calls.includes(`${directory}/kitty`));
  assert.equal(calls.includes(BREW), false);
});

test("relative, empty, UNC, quoted, overlong and control-character PATH entries are ignored", async () => {
  const unsafe = [
    "",
    ".",
    "bin",
    "../bin",
    "~/bin",
    "$HOME/bin",
    "$(not-a-command)",
    '"/quoted/bin"',
    "C:\\Tools",
    "\\\\server\\tools",
    "//server/tools",
    "/bad\0dir",
    "/bad\ndir",
    "/bad\tdir",
    "/bad\x1bdir",
    "/bad\x7fdir",
    "/bad\u009bdir",
    `/${"x".repeat(4096)}`,
  ];
  const { setup, calls } = await inspect({
    platform: "linux",
    env: { PATH: [...unsafe, "/safe bin ", ""].join(":") },
    isExecutable: async () => false,
  });
  assert.deepEqual(calls, ["/safe bin /ghostty", "/safe bin /kitty"]);
  assert.deepEqual(setup.terminals, []);
  noInstall(setup);
});

test("normalized repeated PATH directories are not probed repeatedly", async () => {
  const { calls } = await inspect({ platform: "linux", env: { PATH: "/tools:/tools/:/tools/./:/tools//" } });
  assert.deepEqual(calls, ["/tools/ghostty", "/tools/kitty"]);
});

test("PATH search is bounded to its first 64 fields", async () => {
  const paths = Array.from({ length: 1000 }, (_, index) => `/dir/${index}`);
  const { setup, calls } = await inspect({
    platform: "linux",
    env: { PATH: paths.join(":") },
    files: ["/dir/64/ghostty"],
  });
  assert.equal(calls.length, 128);
  assert.ok(calls.includes("/dir/63/ghostty"));
  assert.equal(calls.includes("/dir/64/ghostty"), false);
  assert.deepEqual(setup.terminals, []);
});

test("oversized PATH is ignored rather than truncated into a different candidate", async () => {
  const { calls } = await inspect({
    platform: "linux",
    env: { PATH: `/first:${"/extra:".repeat(5000)}` },
    files: ["/first/ghostty"],
  });
  assert.deepEqual(calls, []);
});

test("the full candidate path also has a length bound", async () => {
  const { calls } = await inspect({ platform: "linux", env: { PATH: `/${"x".repeat(4094)}` } });
  assert.deepEqual(calls, []);
});

test("malformed environment values are not coerced, executed, or used as terminal evidence", async () => {
  const poisonous = {
    toString() {
      throw new Error("No coercion allowed");
    },
  };
  for (const value of [undefined, null, 17, false, {}, [], poisonous]) {
    const { setup, calls } = await inspect({
      platform: "linux",
      env: {
        PATH: value,
        TERM: value,
        TERM_PROGRAM: value,
        KITTY_WINDOW_ID: value,
        GHOSTTY_RESOURCES_DIR: value,
        HOME: value,
      },
    });
    assert.deepEqual(calls, []);
    assert.equal(setup.usingCapableTerminal, false);
    noInstall(setup);
    assert.ok(setup.guidance.some((line) => line.includes(GUIDE)));
  }
});

test("unsafe home overrides do not result in user app probes", async () => {
  for (const home of ["", "relative", "~/home", "//server/home", "/bad\nhome", {}, 42, `/${"x".repeat(4096)}`]) {
    const { calls } = await inspect({ home });
    assert.deepEqual(calls, [
      GHOSTTY,
      KITTY,
      "/Applications/Kitty.app/Contents/MacOS/kitty",
      BREW,
      "/usr/local/bin/brew",
    ]);
  }
});

test("an explicit home overrides HOME, otherwise an absolute HOME supplies user app paths", async () => {
  const path = "/workspace/Environment Home/Applications/Ghostty.app/Contents/MacOS/ghostty";
  const env = { HOME: "/workspace/Environment Home" };
  const fromEnvironment = await inspect({ env, home: undefined, files: [path] });
  assert.deepEqual(fromEnvironment.setup.terminals, [{ name: "Ghostty", path }]);
  const overridden = await inspect({ env, home: HOME, files: [path] });
  assert.equal(overridden.calls.includes(path), false);
  assert.deepEqual(overridden.setup.terminals, []);
});

test("overlapping app roots and Homebrew PATH locations are deduplicated", async () => {
  const { calls } = await inspect({ home: "/", env: { PATH: "/opt/homebrew/bin:/usr/local/bin" } });
  assert.equal(new Set(calls).size, calls.length);
});

test("macOS returns a consent-only recipe for the exact Homebrew path", async () => {
  for (const brew of [BREW, "/usr/local/bin/brew", "/custom brew/bin/brew"]) {
    const { setup } = await inspect({ env: { PATH: "/custom brew/bin" }, files: [brew] });
    assert.equal(setup.platform, "darwin");
    assert.deepEqual(setup.terminals, []);
    recipe(setup, brew);
  }
});

test("missing Homebrew produces official manual DMG guidance, not a guessed command", async () => {
  const { setup } = await inspect({ env: { PATH: "/empty" } });
  noInstall(setup);
  assert.equal(Object.hasOwn(setup, "brew"), false);
  assert.match(setup.reason, /^No .*Homebrew was found/u);
  assert.match(setup.guidance.join("\n"), /official signed macOS DMG/u);
  assert.ok(setup.guidance.some((line) => line.includes(GUIDE)));
});

test("filesystem probe failures are treated as unavailable candidates and allow fallback", async () => {
  const { setup } = await inspect({
    env: { PATH: "/unreadable" },
    isExecutable: async (path) => {
      if (path.startsWith("/unreadable/")) throw Object.assign(new Error("unavailable"), { code: "EACCES" });
      return path === BREW;
    },
  });
  recipe(setup);
});

test("a malformed injected probe cannot turn a truthy non-boolean into an executable", async () => {
  const { setup } = await inspect({ isExecutable: async () => "yes" });
  assert.deepEqual(setup.terminals, []);
  assert.equal(setup.brew, undefined);
  noInstall(setup);
});

test("SSH markers suppress macOS desktop installation even with Homebrew available", async () => {
  for (const key of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) {
    const { setup } = await inspect({ env: { [key]: "synthetic remote marker" }, files: [BREW] });
    noInstall(setup);
    assert.equal(setup.brew, BREW);
    assert.match(setup.reason, /SSH.*no desktop terminal installation/u);
    assert.match(setup.guidance.join("\n"), /local desktop, not the SSH host/u);
    assert.ok(setup.guidance.some((line) => line.includes(GUIDE)));
    assert.equal(JSON.stringify(setup).includes("synthetic remote marker"), false);
  }
});

test("SSH can retain direct-terminal evidence without offering any remote install", async () => {
  const { setup } = await inspect({ env: { SSH_TTY: "/dev/pts/1", TERM: "xterm-ghostty" }, files: [BREW] });
  assert.equal(setup.usingCapableTerminal, true);
  noInstall(setup);
  assert.match(setup.reason, /SSH/u);
});

test("an agent socket and empty SSH variables alone do not mean this is a remote session", async () => {
  const { setup } = await inspect({
    env: { SSH_AUTH_SOCK: "/synthetic/agent.sock", SSH_TTY: "", SSH_CONNECTION: "", SSH_CLIENT: "" },
    files: [BREW],
  });
  recipe(setup);
});

test("malformed but present SSH markers conservatively suppress installation", async () => {
  for (const value of [42, false, {}, []]) {
    const { setup } = await inspect({ env: { SSH_CONNECTION: value }, files: [BREW] });
    noInstall(setup);
    assert.match(setup.reason, /SSH/u);
  }
});

test("direct Ghostty or Kitty evidence avoids a duplicate installation", async () => {
  for (const env of [
    { TERM_PROGRAM: "Ghostty" },
    { TERM_PROGRAM: "gHoStTy" },
    { TERM_PROGRAM: "KiTtY" },
    { TERM: "xterm-ghostty" },
    { TERM: "xterm-kitty" },
    { KITTY_WINDOW_ID: "0" },
    { KITTY_WINDOW_ID: "17" },
    { GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources" },
  ]) {
    const { setup } = await inspect({ env, files: [BREW] });
    assert.deepEqual(setup.terminals, []); // An environment hint is not an invented executable path.
    assert.equal(setup.usingCapableTerminal, true);
    noInstall(setup);
    assert.match(setup.reason, /direct Ghostty or Kitty/u);
    assert.match(setup.guidance.join("\n"), /actual graphics support.*not a guarantee/u);
  }
});

test("multiplexers never claim direct graphics support", async () => {
  for (const marker of [
    { TMUX: "/synthetic/tmux,1,0" },
    { STY: "123.session" },
    { TERM: "screen-256color" },
    { TERM: "TMUX-256color" },
    { TERM_PROGRAM: "tmux" },
    { TERM_PROGRAM: "screen" },
    { TMUX: {} },
  ]) {
    const { setup } = await inspect({
      env: { TERM_PROGRAM: "Ghostty", KITTY_WINDOW_ID: "3", ...marker },
      files: [KITTY, BREW],
    });
    assert.equal(setup.usingCapableTerminal, false);
    assert.deepEqual(setup.terminals, [{ name: "Kitty", path: KITTY }]);
    noInstall(setup);
    assert.match(setup.reason, /inside tmux\/screen/u);
    assert.match(setup.guidance.join("\n"), /text math in tmux\/screen.*outside the multiplexer/u);
  }
});

test("inherited hints inside tmux are not proof of a direct session or an installed executable", async () => {
  const { setup } = await inspect({ env: { TERM_PROGRAM: "Ghostty", TMUX: "/synthetic/tmux" }, files: [BREW] });
  assert.equal(setup.usingCapableTerminal, false);
  recipe(setup);
  assert.match(setup.reason, /inside tmux\/screen/u);
});

test("empty multiplexer markers do not mask a direct terminal", async () => {
  const { setup } = await inspect({ env: { TERM_PROGRAM: "Ghostty", TMUX: "", STY: "" }, files: [BREW] });
  assert.equal(setup.usingCapableTerminal, true);
  noInstall(setup);
});

test("a named other terminal takes precedence over inherited Ghostty/Kitty hints", async () => {
  for (const program of ["Apple_Terminal", "iTerm.app", "vscode", "unrecognized"]) {
    const { setup } = await inspect({
      env: { TERM_PROGRAM: program, TERM: "xterm-kitty", KITTY_WINDOW_ID: "5", GHOSTTY_RESOURCES_DIR: "/stale" },
      files: [BREW],
    });
    assert.equal(setup.usingCapableTerminal, false);
    recipe(setup);
  }
});

test("partial names, invalid window IDs and forced protocols are not direct-terminal evidence", async () => {
  for (const env of [
    { TERM_PROGRAM: "not-ghostty" },
    { TERM: "not-xterm-kitty" },
    { KITTY_WINDOW_ID: "unknown" },
    { GHOSTTY_RESOURCES_DIR: "relative" },
    { PI_IMAGE_PROTOCOL: "kitty" },
    { TERM_PROGRAM: "Ghostty\n" },
  ]) {
    const { setup } = await inspect({ env, files: [BREW] });
    assert.equal(setup.usingCapableTerminal, false);
    recipe(setup);
  }
});

test("Linux detects Ghostty and Kitty on PATH without looking for desktop bundles or Homebrew", async () => {
  for (const [name, binary] of [
    ["Ghostty", "ghostty"],
    ["Kitty", "kitty"],
  ]) {
    const path = `/opt/Terminal Apps/bin/${binary}`;
    const { setup, calls } = await inspect({
      platform: "linux",
      env: { PATH: "/opt/Terminal Apps/bin" },
      files: [path, BREW, GHOSTTY, KITTY],
    });
    assert.deepEqual(setup.terminals, [{ name, path }]);
    assert.equal(setup.usingCapableTerminal, false);
    assert.equal(setup.brew, undefined);
    noInstall(setup);
    assert.deepEqual(calls, ["/opt/Terminal Apps/bin/ghostty", "/opt/Terminal Apps/bin/kitty"]);
  }
});

test("Linux and WSL offer only official manual distro guidance, even if Homebrew exists", async () => {
  for (const extra of [{}, { WSL_DISTRO_NAME: "Ubuntu" }]) {
    const { setup, calls } = await inspect({
      platform: "linux",
      env: { PATH: "/linux/bin", ...extra },
      files: ["/linux/bin/brew", BREW, GHOSTTY],
    });
    noInstall(setup);
    assert.equal(setup.brew, undefined);
    assert.deepEqual(setup.terminals, []);
    assert.equal(
      calls.some((path) => path.endsWith("/brew")),
      false,
    );
    assert.match(setup.guidance.join("\n"), /distro\/community.*packages and support vary/u);
    assert.match(setup.guidance.join("\n"), /No repositories are added and no sudo command is run/u);
    assert.ok(setup.guidance.some((line) => line.includes(GUIDE)));
  }
});

test("Windows, FreeBSD, OpenBSD and AIX stay manual and perform no filesystem probes", async () => {
  for (const platform of ["win32", "freebsd", "openbsd", "aix"]) {
    const { setup, calls } = await inspect({
      platform,
      env: { PATH: "C:\\Tools;\\\\server\\share;/unix", TERM_PROGRAM: "Ghostty" },
      home: "\\\\server\\home",
      isExecutable: async () => true,
    });
    assert.equal(setup.platform, platform);
    assert.equal(setup.usingCapableTerminal, false);
    assert.deepEqual(setup.terminals, []);
    assert.deepEqual(calls, []);
    assert.equal(setup.brew, undefined);
    noInstall(setup);
    assert.match(setup.reason, /no supported automatic/u);
    assert.ok(setup.guidance.some((line) => line.includes(GUIDE)));
  }
});

test("direct Rex terminal evidence is recognized as capable without offering Ghostty install", async () => {
  for (const env of [{ TERM_PROGRAM: "rex", TERM: "xterm-rex" }, { TERM: "xterm-rex" }]) {
    const { setup } = await inspect({ env, files: [BREW] });
    assert.equal(setup.usingCapableTerminal, true);
    noInstall(setup);
    assert.match(setup.reason, /direct Rex session/u);
  }
  const underTmux = await inspect({
    env: { TERM_PROGRAM: "rex", TERM: "tmux-256color", TMUX: "/tmp/tmux" },
    files: [BREW],
  });
  assert.equal(underTmux.setup.usingCapableTerminal, false);
});

test("inspection is idempotent, does not mutate inputs, and refreshes rather than caching decisions", async () => {
  const files = new Set([BREW]);
  const options = Object.freeze({
    platform: "darwin",
    env: Object.freeze({ PATH: "/tools", TERM_PROGRAM: "Apple_Terminal" }),
    home: HOME,
    isExecutable: async (path) => files.has(path),
  });
  const initial = await inspectTerminalSetup(options);
  assert.deepEqual(await inspectTerminalSetup(options), initial);
  files.add("/tools/kitty");
  const installed = await inspectTerminalSetup(options);
  assert.deepEqual(installed.terminals, [{ name: "Kitty", path: "/tools/kitty" }]);
  noInstall(installed);
  assert.equal(installed.usingCapableTerminal, false);
  files.delete("/tools/kitty");
  assert.deepEqual(await inspectTerminalSetup(options), initial);
  const mutated = await inspectTerminalSetup(options);
  mutated.install.args.push("--not-real");
  mutated.guidance.length = 0;
  mutated.terminals.push({ name: "Ghostty", path: "/invented" });
  assert.deepEqual(await inspectTerminalSetup(options), initial);
});

test("platform defaults to the native platform while filesystem access remains injectable", async () => {
  const setup = await inspectTerminalSetup({ env: {}, home: "", isExecutable: async () => false });
  assert.equal(setup.platform, process.platform);
  noInstall(setup);
});

test("real filesystem probes require a regular file and X_OK, following executable symlinks only", async (t) => {
  assert.ok(["darwin", "linux"].includes(process.platform), "POSIX permission verification requires macOS/Linux");
  const directory = await mkdtemp(join(tmpdir(), "rich content setup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ghostty = join(directory, "ghostty");
  const kitty = join(directory, "kitty");
  // Not a runnable program: inspecting these files must never try to execute them.
  await writeFile(ghostty, "synthetic terminal fixture, not executable content\n", { mode: 0o600 });
  await chmod(ghostty, 0o600);
  await mkdir(kitty, { mode: 0o700 });
  const options = { platform: "linux", env: { PATH: directory }, home: "" };
  assert.deepEqual((await inspectTerminalSetup(options)).terminals, []);
  await chmod(ghostty, 0o700);
  const installed = await inspectTerminalSetup(options);
  assert.deepEqual(installed.terminals, [{ name: "Ghostty", path: ghostty }]);
  noInstall(installed);
  await rm(kitty, { recursive: true });
  await symlink(ghostty, kitty);
  assert.deepEqual((await inspectTerminalSetup(options)).terminals, [
    { name: "Ghostty", path: ghostty },
    { name: "Kitty", path: kitty },
  ]);
  await chmod(ghostty, 0o600);
  assert.deepEqual((await inspectTerminalSetup(options)).terminals, []);
  await rm(ghostty);
  assert.deepEqual((await inspectTerminalSetup(options)).terminals, []); // A dangling symlink is not executable.
});
