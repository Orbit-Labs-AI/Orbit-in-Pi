import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { installationCommand, offerTerminalInstallation } from "../../src/setup/install.ts";
import { runInstallCommand } from "../../src/setup/process.ts";

const SUCCESS = { code: 0, killed: false };
const BREW = "/synthetic tools/brew";
const RECIPE = { command: BREW, args: ["install", "--cask", "ghostty"] };

function available(install = structuredClone(RECIPE)) {
  return {
    platform: "darwin",
    terminals: [],
    usingCapableTerminal: false,
    brew: install.command,
    reason: "Synthetic Homebrew is available.",
    guidance: ["Synthetic manual guidance."],
    install,
  };
}

function installed(name = "Ghostty") {
  return {
    platform: "darwin",
    terminals: [{ name, path: `/synthetic/${name}` }],
    usingCapableTerminal: false,
    reason: `${name} is already installed.`,
    guidance: ["Open the terminal yourself; settings remain unchanged."],
  };
}

// Every report and command is injected; no filesystem inspection or package manager runs here.
function offering(reports = [available(), available(), installed()]) {
  const calls = { inspect: 0, confirm: [], progress: [], run: [], order: [] };
  const f = { calls, approve: true, run: async () => SUCCESS };
  f.options = {
    inspect: async () => {
      calls.order.push("inspect");
      assert.ok(calls.inspect < reports.length, "Unexpected reinspection");
      const report = structuredClone(reports[calls.inspect++]);
      await f.onInspect?.(calls.inspect);
      return report;
    },
    confirm: async (recipe) => {
      calls.order.push("confirm");
      calls.confirm.push(structuredClone(recipe));
      return f.confirm ? f.confirm(recipe) : f.approve;
    },
    progress: (recipe) => {
      calls.order.push("progress");
      calls.progress.push(structuredClone(recipe));
    },
    run: async (command, args, options) => {
      calls.order.push("run");
      calls.run.push({ command, args: [...args], options });
      return f.run(command, args, options);
    },
  };
  f.offer = () => offerTerminalInstallation(f.options);
  return f;
}

function noCommand(f) {
  assert.deepEqual(f.calls.run, []);
  assert.deepEqual(f.calls.progress, []);
}

test("declining optional terminal consent makes no command or recheck", async () => {
  const f = offering([available()]);
  f.approve = false;
  const result = await f.offer();
  assert.equal(result.status, "cancelled");
  assert.deepEqual(result.report, available());
  assert.deepEqual(f.calls.order, ["inspect", "confirm"]);
  assert.deepEqual(f.calls.confirm, [RECIPE]);
  noCommand(f);
});

test("approval rechecks the exact plan, reports progress, executes once and verifies Ghostty", async () => {
  const f = offering();
  const controller = new AbortController();
  f.options.signal = controller.signal;
  const result = await f.offer();
  assert.equal(result.status, "installed");
  assert.deepEqual(result.report, installed());
  assert.match(result.message, /Open it yourself.*pi --continue/u);
  assert.match(result.message, /settings were not changed/u);
  assert.deepEqual(f.calls.order, ["inspect", "confirm", "inspect", "progress", "run", "inspect"]);
  assert.deepEqual(f.calls.confirm, [RECIPE]);
  assert.deepEqual(f.calls.progress, [RECIPE]);
  assert.deepEqual(f.calls.run, [{ ...RECIPE, options: { signal: controller.signal } }]);
});

test("the confirmation callback receives a defensive copy, not a mutable command authorization", async () => {
  const f = offering();
  f.confirm = async (recipe) => {
    recipe.command = "/synthetic/different-brew";
    recipe.args.push("--unexpected");
    return true;
  };
  assert.equal((await f.offer()).status, "installed");
  assert.equal(f.calls.run[0].command, BREW);
  assert.deepEqual(f.calls.run[0].args, RECIPE.args);
});

for (const report of [
  installed(),
  installed("Kitty"),
  {
    platform: "linux",
    terminals: [],
    usingCapableTerminal: false,
    reason: "Manual installation only.",
    guidance: ["Use the official manual guide."],
  },
]) {
  test(`no install recipe (${report.reason}) skips consent and commands`, async () => {
    const f = offering([report]);
    const result = await f.offer();
    assert.deepEqual(result, { status: "skipped", message: report.reason, report });
    assert.deepEqual(f.calls.order, ["inspect"]);
    noCommand(f);
  });
}

for (const recipe of [
  { command: "/synthetic/changed-brew", args: [...RECIPE.args] },
  { command: BREW, args: ["install", "--cask", "different-app"] },
]) {
  test(`a changed ${recipe.command === BREW ? "argument list" : "command path"} cancels instead of reusing consent`, async () => {
    const latest = available(recipe);
    const f = offering([available(), latest]);
    const result = await f.offer();
    assert.equal(result.status, "cancelled");
    assert.match(result.message, /plan changed.*confirmation/u);
    assert.deepEqual(result.report, latest);
    assert.deepEqual(f.calls.order, ["inspect", "confirm", "inspect"]);
    noCommand(f);
  });
}

for (const name of ["Ghostty", "Kitty"]) {
  test(`${name} installed while the prompt was open suppresses the approved command`, async () => {
    const latest = installed(name);
    const f = offering([available(), latest]);
    const result = await f.offer();
    assert.equal(result.status, "skipped");
    assert.deepEqual(result.report, latest);
    assert.deepEqual(f.calls.order, ["inspect", "confirm", "inspect"]);
    noCommand(f);
  });
}

for (const phase of ["before offer", "during consent", "during recheck", "during execution"]) {
  test(`abort ${phase} cancels without any later command or verification`, async () => {
    const f = offering([available(), available()]);
    const controller = new AbortController();
    f.options.signal = controller.signal;
    if (phase === "before offer") controller.abort();
    if (phase === "during consent")
      f.confirm = async () => {
        controller.abort();
        return true;
      };
    if (phase === "during recheck")
      f.onInspect = (count) => {
        if (count === 2) controller.abort();
      };
    if (phase === "during execution")
      f.run = async (_command, _args, options) => {
        assert.equal(options.signal, controller.signal);
        controller.abort();
        return { code: -1, killed: true };
      };
    const result = await f.offer();
    assert.equal(result.status, "cancelled");
    assert.match(result.message, /cancelled/u);
    assert.equal(f.calls.inspect, phase === "before offer" || phase === "during consent" ? 1 : 2);
    assert.equal(f.calls.confirm.length, phase === "before offer" ? 0 : 1);
    if (phase === "during execution") assert.equal(f.calls.run.length, 1);
    else noCommand(f);
  });
}

for (const [label, outcome] of [
  ["nonzero exit", { code: 1, killed: false }],
  ["timeout with null exit", { code: -1, killed: true }],
  ["timeout despite zero exit", { code: 0, killed: true }],
]) {
  test(`terminal ${label} is a failure, with no retry or claimed installation`, async () => {
    const f = offering([available(), available()]);
    f.run = async () => outcome;
    const result = await f.offer();
    assert.equal(result.status, "failed");
    assert.match(result.message, /failed or timed out.*partial changes/u);
    assert.equal(f.calls.run.length, 1);
    assert.equal(f.calls.inspect, 2);
    assert.deepEqual(result.report, available());
  });
}

test("a thrown command error becomes a bounded failure message without leaking child diagnostics", async () => {
  const f = offering([available(), available()]);
  f.run = async () => {
    throw new Error("SYNTHETIC_PRIVATE_REGISTRY_DIAGNOSTIC");
  };
  const result = await f.offer();
  assert.equal(result.status, "failed");
  assert.match(result.message, /could not complete.*no automatic retry or rollback/u);
  assert.doesNotMatch(result.message, /SYNTHETIC_PRIVATE_REGISTRY_DIAGNOSTIC/u);
  assert.equal(f.calls.run.length, 1);
  assert.equal(f.calls.inspect, 2);
});

for (const latest of [available(), installed("Kitty")]) {
  test(`zero exit is not success without a verified Ghostty (${latest.terminals.length ? "Kitty only" : "none"})`, async () => {
    const f = offering([available(), available(), latest]);
    const result = await f.offer();
    assert.equal(result.status, "failed");
    assert.match(result.message, /Ghostty was not found.*graphics have not been enabled/u);
    assert.deepEqual(result.report, latest);
    assert.equal(f.calls.run.length, 1);
    assert.equal(f.calls.inspect, 3);
  });
}

test("installationCommand quotes literal POSIX arguments and removes terminal control characters", () => {
  assert.equal(installationCommand(RECIPE), "'/synthetic tools/brew' 'install' '--cask' 'ghostty'");
  assert.equal(
    installationCommand({ command: "/a'b/$HOME", args: ["", "$(literal);*", "a\nb\x1bc\x7fd\u009be"] }),
    "'/a'\\''b/$HOME' '' '$(literal);*' 'a?b?c?d?e'",
  );
});

function processFixture(t) {
  const cwd = tempDir(t);
  return { cwd, env: { HOME: cwd, PI_CODING_AGENT_DIR: join(cwd, "agent"), PATH: "", NODE_OPTIONS: "" } };
}

test(
  "runInstallCommand keeps argv literal, overrides unsafe interactive flags and has no terminal input/output",
  { timeout: 7000 },
  async (t) => {
    const options = processFixture(t);
    const output = join(options.cwd, "synthetic-result.json");
    const literal = [
      "two words",
      "one'quote",
      'two"quotes',
      "$HOME",
      "$(echo not-expanded)",
      "`echo not-expanded`",
      "; exit 91",
      "*",
      "a\nb",
      "--flag=value",
      "",
    ];
    const flags = [
      "NONINTERACTIVE",
      "HOMEBREW_NO_AUTO_UPDATE",
      "HOMEBREW_NO_ANALYTICS",
      "HOMEBREW_NO_ENV_HINTS",
      "HOMEBREW_NO_SUDO",
    ];
    const parent = Object.fromEntries(flags.map((name) => [name, process.env[name]]));
    for (const name of flags) options.env[name] = "0";
    options.env.PI_RICH_CONTENT_SYNTHETIC = "literal environment value";
    const script = `
    const fs = require('node:fs');
    const tty = require('node:tty');
    const flags = ['NONINTERACTIVE', 'HOMEBREW_NO_AUTO_UPDATE', 'HOMEBREW_NO_ANALYTICS', 'HOMEBREW_NO_ENV_HINTS', 'HOMEBREW_NO_SUDO'];
    fs.writeFileSync(process.argv[1], JSON.stringify({
      argv: process.argv.slice(2), cwd: process.cwd(), home: process.env.HOME, path: process.env.PATH,
      fixture: process.env.PI_RICH_CONTENT_SYNTHETIC,
      flags: Object.fromEntries(flags.map(name => [name, process.env[name]])),
      tty: [0, 1, 2].map(fd => tty.isatty(fd)), stdin: fs.readFileSync(0, 'utf8'),
    }));
    process.stdout.write('SYNTHETIC_STDOUT_MUST_BE_DISCARDED');
    process.stderr.write('SYNTHETIC_STDERR_MUST_BE_DISCARDED');
  `;
    const result = await runInstallCommand(process.execPath, ["-e", script, "--", output, ...literal], {
      ...options,
      timeout: 3000,
    });
    assert.deepEqual(result, SUCCESS);
    assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), {
      argv: literal,
      cwd: options.cwd,
      home: options.cwd,
      path: "",
      fixture: "literal environment value",
      flags: Object.fromEntries(flags.map((name) => [name, "1"])),
      tty: [false, false, false],
      stdin: "",
    });
    assert.deepEqual(Object.fromEntries(flags.map((name) => [name, process.env[name]])), parent);
    for (const name of flags) assert.equal(options.env[name], "0", "Caller environment must not be mutated");
  },
);

test("runInstallCommand returns nonzero exit status without inventing cancellation", { timeout: 7000 }, async (t) => {
  const options = processFixture(t);
  assert.deepEqual(await runInstallCommand(process.execPath, ["-e", "process.exit(7)"], options), {
    code: 7,
    killed: false,
  });
});

test("runInstallCommand bounds a hanging process with its timeout", { timeout: 7000 }, async (t) => {
  const options = processFixture(t);
  const result = await runInstallCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    ...options,
    timeout: 100,
  });
  assert.equal(result.killed, true);
  assert.notEqual(result.code, 0);
});

test(
  "runInstallCommand cancels an active process even when graceful signals are ignored",
  { timeout: 8000 },
  async (t) => {
    const options = processFixture(t);
    const ready = join(options.cwd, "ready");
    const controller = new AbortController();
    const job = runInstallCommand(
      process.execPath,
      [
        "-e",
        `
    process.on('SIGTERM', () => {});
    process.on('SIGINT', () => {});
    require('node:fs').writeFileSync(process.argv[1], 'ready');
    setInterval(() => {}, 1000);
  `,
        "--",
        ready,
      ],
      { ...options, signal: controller.signal, timeout: 5000 },
    );
    try {
      const deadline = Date.now() + 3000;
      while (!existsSync(ready) && Date.now() < deadline) await delay(10);
      assert.equal(existsSync(ready), true, "The synthetic child must start before cancellation");
      controller.abort();
      assert.deepEqual(await job, { code: -1, killed: true });
    } finally {
      controller.abort();
      await job; // Always reap the bounded child before removing its temporary files.
    }
  },
);

test("an already-aborted signal returns without spawning, even with an invalid cwd", { timeout: 7000 }, async (t) => {
  const options = processFixture(t);
  const output = join(options.cwd, "must-not-exist");
  const controller = new AbortController();
  controller.abort();
  const result = await runInstallCommand(
    process.execPath,
    ["-e", "require('node:fs').writeFileSync(process.argv[1], 'unexpected spawn')", "--", output],
    { ...options, cwd: join(options.cwd, "nonexistent"), signal: controller.signal },
  );
  assert.deepEqual(result, { code: -1, killed: true });
  assert.equal(existsSync(output), false);
});

test("cancellation stops a detached descendant even when its launcher exits first", { timeout: 25_000 }, async (t) => {
  const options = processFixture(t);
  const ready = join(options.cwd, "detached-pid");
  const controller = new AbortController();
  const descendant = `
    process.on('SIGINT', () => {});
    process.on('SIGTERM', () => {});
    const path=${JSON.stringify(ready)};
    const fs=require("node:fs");
    fs.writeFileSync(path+".tmp",String(process.pid));
    fs.renameSync(path+".tmp",path);
    setInterval(() => {}, 1000);
  `;
  const launcher = `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {detached:true,stdio:'ignore'}).unref();
    process.on('SIGINT', () => {
      require("node:fs").writeFileSync("launcher-exited","interrupted");
      process.exit(0);
    });
    setInterval(() => {}, 1000);
  `;
  let pid;
  const job = runInstallCommand(process.execPath, ["-e", launcher], {
    ...options,
    signal: controller.signal,
    timeout: 15000,
  });
  try {
    await until(() => existsSync(ready), "the detached process to install both signal handlers", { timeoutMs: 10000 });
    pid = Number(readFileSync(ready, "utf8"));
    assert.ok(pid > 1 && pid !== process.pid);
    controller.abort();
    assert.deepEqual(await job, { code: 0, killed: true });
    assert.equal(readFileSync(join(options.cwd, "launcher-exited"), "utf8"), "interrupted");
    await until(
      () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
          pid = undefined;
          return true;
        }
      },
      "the detached process to exit after its launcher",
      { timeoutMs: 6000 },
    );
    pid = 0;
  } finally {
    controller.abort();
    if (pid === undefined && existsSync(ready)) pid = Number(readFileSync(ready, "utf8"));
    if (pid > 1 && pid !== process.pid) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* Already gone. */
      }
    }
    await job;
  }
});

test(
  "spawn errors are sanitized and do not leak command, arguments or filesystem paths",
  { timeout: 7000 },
  async (t) => {
    const options = processFixture(t);
    const output = join(options.cwd, "must-not-exist");
    await assert.rejects(
      runInstallCommand(
        process.execPath,
        ["-e", "require('node:fs').writeFileSync(process.argv[1], 'unexpected spawn')", "--", output],
        { ...options, cwd: join(options.cwd, "nonexistent"), timeout: 1000 },
      ),
      (error) => {
        assert.equal(error.message, "The installation command could not be started.");
        assert.doesNotMatch(error.message, /nonexistent|must-not-exist|unexpected spawn/u);
        return true;
      },
    );
    assert.equal(existsSync(output), false);
  },
);
