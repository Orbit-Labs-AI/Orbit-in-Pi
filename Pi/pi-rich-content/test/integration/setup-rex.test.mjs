import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { VersionLog } from "../../src/kit/lifecycle/record.ts";
import { PANE_PROGRAM } from "../../src/pane/exec.ts";
import { SetupCommand } from "../../src/setup/command.ts";
import { afterRestart, recordRule, removeRule, rexConfig, TRUST_RULE, trustPane } from "../../src/setup/rex.ts";
import { sessionScope } from "../support/scope.mjs";

/**
 * Rex with a configuration file of its own, as far as rules go. It stops at a line that is no Lua, as the real one does,
 * and says what it read last. `refuses` stands for a version that does not know such rules.
 */
function fakeRex(t, { text, refuses = false } = {}) {
  const folder = tempDir(t);
  const file = join(folder, "init.lua");
  if (text !== undefined) writeFileSync(file, text);
  const state = { rules: [], reloads: 0, calls: [] };
  const read = () => {
    const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
    const broken = lines.findIndex((line) => line.startsWith("!"));
    if (broken >= 0) return { error: { severity: "error", source: `init.lua:${broken + 1}`, message: "syntax error" } };
    const rules = lines.flatMap((line) => {
      const command = /^rex\.set\("resume\.trust\.\w+", \{ command = \{ (.*) \} \}\)$/.exec(line)?.[1];
      return command
        ? [{ rule: { command: JSON.parse(`[${command.replace("rex.match.uuid", '{"match":"uuid"}')}]`) } }]
        : [];
    });
    return { rules: refuses ? [] : rules };
  };
  const exec = async (program, args) => {
    state.calls.push(args.join(" "));
    assert.deepEqual([program, args[0]], ["rex", "--autostart=false"]);
    if (args.at(-1) === "program_resume_records")
      return { code: 0, stdout: JSON.stringify({ records: state.records }) };
    assert.deepEqual([args[1], args[3]], ["config", "--json"]);
    const { error, rules = [] } = read();
    const diagnostics = [{ severity: "warning", source: "init.lua:1", message: "a key" }, ...(error ? [error] : [])];
    if (args[2] === "reload") Object.assign(state, { reloads: state.reloads + 1, ...(error ? {} : { rules }) });
    const stdout = JSON.stringify({ path: file, exists: existsSync(file), resume_rules: rules, diagnostics });
    return { code: error ? 1 : 0, stdout, stderr: error ? "Error: the configuration has errors" : "", killed: false };
  };
  return { exec, file, folder, state, text: () => (existsSync(file) ? readFileSync(file, "utf8") : undefined) };
}
const yes = async () => true;

test("the rule names one program and one script, and is written only after a yes", async (t) => {
  assert.equal(
    TRUST_RULE,
    `rex.set("resume.trust.pi_viewer", { command = { "node", "${PANE_PROGRAM}", "--resume", rex.match.uuid } })`,
  );
  const mine = "-- my keys\nrex.bind('a')";
  const f = fakeRex(t, { text: mine });
  chmodSync(f.file, 0o644);
  const asked = [];
  const no = await trustPane(f.exec, async (...question) => {
    asked.push(question);
    return false;
  });
  assert.deepEqual([no.message, asked], ["Nothing was changed.", [[f.file, TRUST_RULE]]]);
  assert.equal(f.text(), mine);
  const { added, message } = await trustPane(f.exec, yes);
  assert.equal(added, f.file);
  assert.match(message, /brings the viewer's pane back/);
  assert.ok(f.text().startsWith(`${mine}\n\n-- Pi Rich Content: `));
  assert.ok(f.text().endsWith(`\n${TRUST_RULE}\n`));
  assert.equal(statSync(f.file).mode & 0o777, 0o644);
  assert.equal(f.state.rules.length, 1, "the running Rex knows it");
  const once = f.text();
  const again = await trustPane(f.exec, async () => assert.fail("it is there already"));
  assert.deepEqual([again.message, again.added, f.text()], [message, undefined, once]);
});

test("a rule of an earlier installation is replaced, not joined by a second one", async (t) => {
  const f = fakeRex(t, { text: "-- mine\n" });
  await trustPane(f.exec, yes);
  const current = f.text();
  writeFileSync(f.file, current.replace(PANE_PROGRAM, "/old/pi-viewer.mjs") + "-- later\n");
  assert.equal((await rexConfig(f.exec)).trusted, false);
  await trustPane(f.exec, yes);
  assert.equal(f.text().split("resume.trust.pi_viewer").length, 2);
  assert.ok(f.text().startsWith("-- mine\n-- later\n"));
});

test("a configuration behind a link stays a link, and a missing one is made", async (t) => {
  const f = fakeRex(t);
  mkdirSync(join(f.folder, "dotfiles"));
  const real = join(f.folder, "dotfiles", "rex.lua");
  writeFileSync(real, "-- shared\n");
  symlinkSync(real, f.file);
  await trustPane(f.exec, yes);
  assert.ok(lstatSync(f.file).isSymbolicLink());
  assert.ok(readFileSync(real, "utf8").endsWith(`${TRUST_RULE}\n`));
  const none = fakeRex(t);
  await trustPane(none.exec, yes);
  assert.ok(none.text().startsWith("-- Pi Rich Content: "));
});

test("whatever Rex objects to, its configuration is as it was", async (t) => {
  for (const text of [undefined, "-- mine", "-- mine\n"]) {
    const f = fakeRex(t, { text, refuses: true });
    const { added, level, message } = await trustPane(f.exec, yes);
    assert.match(message, /did not take the rule: the rule is not in force/);
    assert.deepEqual([added, level, f.text()], [undefined, "warning", text]);
  }
  const broken = fakeRex(t, { text: "! no Lua\n" });
  const { message } = await trustPane(broken.exec, async () => assert.fail("nothing to agree to"));
  assert.match(message, /init\.lua:1: syntax error.*Nothing was changed/);
  const raced = fakeRex(t, { text: "-- mine\n", refuses: true });
  const { message: undone } = await trustPane(async (program, args) => {
    // Somebody saves the file in an editor in the same moment.
    if (raced.text().includes(TRUST_RULE)) writeFileSync(raced.file, raced.text().replace("-- mine", "-- mine, newer"));
    return raced.exec(program, args);
  }, yes);
  assert.match(undone, /did not take/);
  assert.equal(raced.text(), "-- mine, newer\n");
});

test("Rex refusing the open pane after reload takes the rule back", async (t) => {
  const f = fakeRex(t, { text: "-- original\n" });
  f.state.records = [{ chosen: true, trusted: false, untrusted_reason: "program_differs" }];
  const result = await trustPane(f.exec, yes, "block:7");
  assert.equal(result.level, "warning");
  assert.match(result.message, /program_differs/);
  assert.equal(f.text(), "-- original\n");
  assert.deepEqual(f.state.rules, []);
});

test("an uninstall takes out what was added, wherever it runs, and nothing else", async (t) => {
  const f = fakeRex(t, { text: "-- mine\n" });
  const log = new VersionLog(f.folder, { dataDir: "data", version: "1.0.0" });
  log.start();
  assert.equal(removeRule(log, f.exec), undefined);
  recordRule(log, (await trustPane(f.exec, yes)).added);
  const step = removeRule(log, f.exec);
  assert.match(step.label, new RegExp(`rule out of .*${basename(f.file)}`));
  await step.run();
  assert.deepEqual([f.text(), f.state.rules], ["-- mine\n", []]);
  assert.equal(removeRule(log, f.exec), undefined, "nothing is left to take out");
});

test("the status asks Rex about the very pane that is open", async (t) => {
  const f = fakeRex(t, { text: "" });
  assert.deepEqual(await afterRestart(f.exec, "block:7"), {
    trusted: false,
    says: "A shell keeps the viewer's place until Pi is back",
  });
  await trustPane(f.exec, yes);
  assert.equal((await afterRestart(f.exec, undefined)).trusted, true, "no pane is open, but the rule is there");
  for (const [records, trusted, says] of [
    [[{ chosen: true, trusted: true }], true, /^Rex brings the viewer's pane back$/],
    [[{ trusted: true }, { chosen: true, untrusted_reason: "program_differs" }], false, /again \(program_differs\)/],
    [[], false, /again \(no_record\)/],
  ]) {
    f.state.records = records;
    const outlook = await afterRestart(f.exec, "block:7");
    assert.equal(outlook.trusted, trusted);
    assert.match(outlook.says, says);
  }
  const gone = async () => ({ code: 4, stdout: "", stderr: "Error: no Rex server is running" });
  assert.deepEqual(await afterRestart(gone, "block:7"), { trusted: false, says: "Error: no Rex server is running" });
});

test("/rich setup rex asks with the file and the line, remembers where it wrote, and needs a pane of Rex", async (t) => {
  const f = fakeRex(t, { text: "" });
  const [questions, notices] = [[], []];
  const ui = {
    notify: (message, level) => notices.push([level, message]),
    confirm: async (title, message) => questions.push(`${title}\n${message}`) > 0,
  };
  const scope = sessionScope(f.folder, { ui, api: { exec: f.exec } });
  const log = new VersionLog(f.folder, { dataDir: "data", version: "1.0.0" });
  log.start();
  const setup = new SetupCommand(scope);
  for (const env of [{ REX_BLOCK: undefined }, { REX_BLOCK: "block:1", TMUX: "/tmp/tmux,1,0" }]) {
    setEnv(t, env);
    await setup.rex(scope.ctx, log);
    assert.match(notices.pop()[1], /start Pi in one of its panes/);
    assert.equal(await setup.afterRestart(), undefined);
  }
  setEnv(t, { TMUX: undefined });
  await setup.rex(scope.ctx, log);
  assert.ok(questions[0].includes(f.file) && questions[0].includes(TRUST_RULE));
  assert.match(notices.pop()[1], /brings the viewer's pane back/);
  assert.equal(log.read().extra.rexRule, f.file);
});
