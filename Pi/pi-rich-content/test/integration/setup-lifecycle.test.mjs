import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { recordingContext, recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import richContent from "../../src/extension.ts";
import { IDENTITY } from "../../src/identity.ts";
import { VersionLog } from "../../src/kit/lifecycle/record.ts";
import { sdk } from "../support/host.mjs";
import { dark } from "../support/viewer.mjs";

// Substitute the two OS boundaries only. The real command, consent, re-inspection, cancellation and records run unchanged.
const sources = new Map(
  [
    ["setup", "inspectTerminalSetup"],
    ["process", "runInstallCommand"],
  ].map(([name, fn]) => [new URL("../../src/setup/" + name + ".ts", import.meta.url).href, fn]),
);
const hook = registerHooks({
  load(url, context, next) {
    const name = sources.get(url);
    if (!name) return next(url, context);
    return {
      shortCircuit: true,
      format: "module",
      source: `export function ${name}(...args){return globalThis.richSetupFixture.${name}(...args)}`,
    };
  },
});
after(() => {
  hook.deregister();
  delete globalThis.richSetupFixture;
});
const brew = "/nonexistent-fixture/brew";
const available = {
  terminals: [],
  guidance: [],
  reason: "Brew available",
  install: { command: brew, args: ["install", "--cask", "ghostty"] },
};
const installed = { terminals: [{ name: "Ghostty" }], guidance: [], reason: "Found" };

async function fixture(t, { mode = "tui", confirm = () => true } = {}) {
  const root = tempDir(t);
  setEnv(t, { PI_CODING_AGENT_DIR: root });
  sdk.initTheme("dark", false);
  const host = recordingPi();
  const state = {
    reports: [],
    jobs: [],
    inspections: 0,
    async inspectTerminalSetup() {
      state.inspections++;
      return state.reports.shift() ?? available;
    },
    async runInstallCommand(cmd, args, { signal }) {
      const done = Promise.withResolvers();
      state.jobs.push({ cmd, args, signal, finish: done.resolve });
      return done.promise;
    },
  };
  globalThis.richSetupFixture = state;
  richContent(host.pi);
  const { ctx, record } = recordingContext(root, {
    mode,
    answers: {
      confirm: (_title, message) => {
        assert.ok(message.includes(brew), "nothing but the synthetic recipe can be approved");
        return confirm();
      },
    },
  });
  Object.assign(ctx.ui, { theme: dark, getEditorText: () => "" });
  const shutdown = () => host.emit("session_shutdown", { reason: "reload" }, ctx);
  t.after(async () => {
    for (const job of state.jobs) job.finish({ code: -1, killed: true });
    await shutdown();
  });
  await host.emit("session_start", { reason: "startup" }, ctx);
  const command = (input = "setup install") => host.commands.get("rich").handler(input, ctx);
  return { state, record, ctx, command, shutdown, log: new VersionLog(root, IDENTITY) };
}

test("print, JSON and RPC never probe a terminal or install an app", async (t) => {
  for (const mode of ["print", "json", "rpc"]) {
    const f = await fixture(t, { mode });
    await f.command("setup");
    await f.command();
    assert.equal(f.state.inspections, 0);
    assert.deepEqual(f.state.jobs, []);
    assert.deepEqual(f.record.questions, []);
    await f.shutdown();
  }
});

test("read-only setup and busy commands never ask to install; a verified install alone leaves an uninstall record", async (t) => {
  const f = await fixture(t);
  const { state, record, command } = f;
  assert.equal(state.inspections, 0);
  await command("setup");
  assert.match(record.notices.at(-1).message, /Math path:[\s\S]*render\.browser/);
  assert.equal(state.inspections, 1);
  f.ctx.isIdle = () => false;
  await command();
  await command("uninstall");
  assert.equal(record.questions.length, 0);
  f.ctx.isIdle = () => true;
  state.reports.push(available, available, installed);
  const job = command();
  await until(() => state.jobs.length === 1, "the approved installer");
  await command();
  assert.match(record.notices.at(-1).message, /Wait until Pi is idle/);
  assert.equal(record.questions.length, 1);
  const [first] = state.jobs;
  assert.deepEqual([first.cmd, first.args], [brew, available.install.args]);
  assert.equal(f.log.read().extra.ghostty, undefined);
  first.finish({ code: 0, killed: false });
  await job;
  assert.equal(f.log.read().extra.ghostty.brew, brew);
  assert.match(record.notices.at(-1).message, /Ghostty is installed/);
  assert.equal(state.inspections, 4);
});

test("shutdown during consent does not wait for a dialog or accept a late approval", async (t) => {
  const reply = Promise.withResolvers();
  const f = await fixture(t, { confirm: () => reply.promise });
  const command = f.command();
  await until(() => f.record.questions.length, "the consent dialog");
  await f.shutdown();
  reply.resolve(true);
  await command;
  assert.equal(f.state.inspections, 1);
  assert.deepEqual(f.state.jobs, []);
  assert.deepEqual(f.record.notices, []);
});

test("shutdown waits for cancellation and suppresses late notices and install records", async (t) => {
  const f = await fixture(t);
  const command = f.command();
  await until(() => f.state.jobs.length, "the installer starts");
  const [job] = f.state.jobs;
  const before = f.record.notices.slice();
  let ended = false;
  const shutdown = f.shutdown().then(() => {
    ended = true;
  });
  await until(() => job.signal.aborted, "the installer receives cancellation");
  assert.equal(ended, false);
  job.finish({ code: 0, killed: false });
  await Promise.all([command, shutdown]);
  assert.deepEqual(f.record.notices, before);
  assert.equal(f.log.read().extra.ghostty, undefined);
});
