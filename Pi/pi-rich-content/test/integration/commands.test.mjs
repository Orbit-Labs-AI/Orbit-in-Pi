import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readJson, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { IDENTITY } from "../../src/identity.ts";
import { createSettings } from "../../src/settings.ts";
import { tui } from "../support/host.mjs";
import { richSession } from "../support/session.mjs";

const config = "pi-rich-content/config.json";
const groups = {
  general: "enabled",
  prompt: "latex",
  render: "math diagrams html images layout frames cjkBold fileLinks placeholders browser",
  input: "mode assist dock",
  attachments: "enabled files mentions sendImages compress preview transcript maxMB",
  artifacts: "enabled open libraries picture",
  viewer: "place",
  keys: "viewer place approve source attachments select reply aside",
  replies: "bar",
  update: "check",
};
const names = Object.entries(groups).flatMap(([group, keys]) => keys.split(" ").map((key) => group + "." + key));
const verbs =
  "status settings set reset on off copy select reply aside attachments view source preview export setup demo repaint update uninstall help".split(
    " ",
  );
test("the real /rich command still offers all switches, actions, completions and configured shortcuts", async (t) => {
  const dir = tempDir(t);
  const { session, rich, notifications, errors } = await richSession(t, dir);
  const runner = session.extensionRunner;
  const command = runner.getCommand("rich");
  const values = async (prefix) => (await command.getArgumentCompletions(prefix))?.map((item) => item.value);
  assert.deepEqual((await values("")).sort(), verbs.slice().sort());
  assert.deepEqual((await values("set ")).sort(), names.map((key) => "set " + key).sort());
  assert.deepEqual(await values("copy "), ["copy all", "copy last"]);
  assert.deepEqual(await values("set render.math "), ["set render.math auto", "set render.math text"]);
  assert.deepEqual(await values("view "), ["view demo"]);
  assert.deepEqual(await values("set enabled "), ["set enabled on", "set enabled off"]);
  assert.deepEqual(await values("setup "), ["setup install", "setup rex"]);
  assert.equal(await values("status"), undefined);
  const { schema } = createSettings(dir);
  assert.match(schema["replies.bar"].text.description, /Reply.*Ask aside.*Select/);
  const settings = createSettings(dir).load();
  for (const key of names.filter((name) => name.startsWith("keys.")))
    assert.ok(runner.getShortcuts({}).has(settings.get(key)), key);
  for (const platform of ["mac", "other"]) {
    const shortcuts = Object.values(schema).flatMap(({ text }) => text.platformKeys?.[platform] ?? []);
    assert.deepEqual(shortcuts, [...new Set(shortcuts)], "two of them would share one shortcut");
  }
  await rich("help");
  for (const name of verbs) assert.ok(notifications.at(-1).message.includes(name), name);
  await rich("set attachments.maxMB 100");
  assert.equal(notifications.at(-1).level, "warning");
  assert.equal(existsSync(join(dir, config)), false);
  await rich("images off");
  assert.match(notifications.at(-1).message, /Unknown subcommand|Usage:/);
  await rich("set keys.viewer ctrl+alt+x");
  assert.match(notifications.at(-1).message, /reload/);
  assert.ok(!runner.getShortcuts({}).has("ctrl+alt+x"));
  await session.reload();
  assert.ok(session.extensionRunner.getShortcuts({}).has("ctrl+alt+x"));
  assert.deepEqual(errors, []);
});

for (const schema of [1, 2, 3]) {
  test(`a revision ${schema} master switch and a rendered preference survive the next unrelated setting change`, async (t) => {
    const dir = writeFiles(tempDir(t), { [config]: { schema, enabled: false, render: { frames: "boxed" } } });
    const { rich, session, errors } = await richSession(t, dir);
    const file = join(dir, config);
    assert.equal(createSettings(dir).load().get("general.enabled"), false);
    await rich("set input.dock on");
    assert.deepEqual(readJson(file), {
      schema: 5,
      general: { enabled: false },
      render: { frames: "boxed" },
      input: { dock: true },
    });
    await rich("set enabled on");
    assert.equal(createSettings(dir).load().get("general.enabled"), true);
    await rich("set enabled off");
    assert.equal(readJson(file).general.enabled, false);
    await rich("reset enabled");
    assert.equal(createSettings(dir).load().get("general.enabled"), true);
    assert.ok(!session.messages.length);
    assert.deepEqual(errors, []);
  });
}

test("the former automatic placement becomes the pane default without losing the rest of the file", (t) => {
  const dir = writeFiles(tempDir(t), {
    [config]: { schema: 4, viewer: { place: "auto", other: true }, render: { frames: "boxed" } },
  });
  const settings = createSettings(dir).load();
  assert.equal(settings.get("viewer.place"), "pane");
  assert.deepEqual(settings.warnings, []);
  assert.deepEqual(readJson(join(dir, config)), { schema: 5, viewer: { other: true }, render: { frames: "boxed" } });
});

test("a damaged settings file warns without disabling rendering, is never overwritten and works again after repair", async (t) => {
  const broken = '{"schema":4,';
  const dir = writeFiles(tempDir(t), { [config]: broken });
  const { session, rich, notifications, errors } = await richSession(t, dir);
  assert.ok(
    notifications.some((note) => /defaults apply/.test(note.message)),
    JSON.stringify(notifications),
  );
  assert.ok(session.getActiveToolNames().includes("artifact"));
  await rich("off");
  assert.equal(readFileSync(join(dir, config), "utf8"), broken);
  writeFileSync(join(dir, config), '{"schema":4}');
  await rich("off");
  assert.equal(readJson(join(dir, config)).general.enabled, false);
  assert.deepEqual(errors, []);
});

test("demo, source and export stay out of the model's history and ignore partial answers and thinking", async (t) => {
  const dir = tempDir(t),
    editors = [],
    questions = [];
  const { session, manager, rich, notifications, errors } = await richSession(t, dir, {
    editor: async (title, text) => {
      editors.push({ title, text });
      return "discard this";
    },
    confirm: async (title, message) => {
      questions.push([title, message]);
      return false;
    },
  });
  for (const kind of ["", "math", "blocks"]) {
    await rich(("demo " + kind).trim());
    const entry = manager.getBranch().at(-1);
    assert.equal(entry.customType, "orbit.rich-content." + (kind ? kind.replace(/s$/, "") + "-" : "") + "demo");
    assert.equal(entry.data.version, IDENTITY.version);
    assert.ok(session.extensionRunner.getEntryRenderer(entry.customType));
  }
  assert.equal(session.messages.length, 0);
  const exportPath = async (args) => {
    await rich(args);
    const message = notifications.at(-1).message;
    const path = /Local, private preview: (.+)\n/.exec(message)?.[1];
    assert.ok(path, message);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    return path;
  };
  const demo = await exportPath("export demo");
  const html = readFileSync(demo, "utf8");
  assert.match(html, /class="katex"/);
  assert.match(html, /data-mermaid/);
  assert.match(html, /<img src="data:image\/png;base64,/);
  const hosts = Array.from({ length: 10 }, (_, index) => `image${index}.example.invalid`);
  const answer =
    "# Complete\n\n" + hosts.map((host) => `![Remote](https://${host}/file.png?value=not-for-the-dialog)`).join("\n");
  manager.appendMessage({ role: "user", content: "User prompt", timestamp: 0 });
  manager.appendMessage({
    role: "assistant",
    stopReason: "stop",
    content: [
      { type: "thinking", thinking: "Private thought" },
      { type: "text", text: answer },
    ],
  });
  manager.appendMessage({
    role: "assistant",
    stopReason: "toolUse",
    content: [{ type: "text", text: "Partial answer" }],
  });
  const saved = JSON.stringify(manager.getBranch());
  const path = await exportPath("export");
  const page = readFileSync(path, "utf8");
  assert.match(page, /Complete/);
  assert.doesNotMatch(page, /<img |User prompt|Partial answer|Private thought/);
  assert.equal(questions.length, 1);
  for (const host of hosts) assert.ok(questions[0][1].includes(host), host);
  assert.doesNotMatch(questions[0][1], /not-for-the-dialog/);
  await rich("source");
  assert.equal(editors[0].text, answer);
  assert.match(editors[0].title, /nothing is sent/);
  assert.equal(JSON.stringify(manager.getBranch()), saved);
  await session.reload();
  for (const file of [demo, path]) assert.equal(existsSync(file), false);
  assert.deepEqual(errors, []);
});

test("the LaTeX instruction follows the switches, is added once and does not leak into print, JSON or RPC", async (t) => {
  const dir = tempDir(t);
  const original = tui.Markdown.prototype.render;
  const { session, rich, errors } = await richSession(t, dir);
  const emit = async () => {
    const systemPromptOptions = { promptGuidelines: [] };
    for (let i = 0; i < 2; i++)
      await session.extensionRunner.emit({
        type: "before_agent_start",
        messageType: "user",
        prompt: "",
        systemPrompt: "",
        systemPromptOptions,
      });
    return systemPromptOptions.promptGuidelines.filter((line) => line.includes("$...$"));
  };
  assert.equal((await emit()).length, 1);
  await rich("set prompt.latex off");
  assert.deepEqual(await emit(), []);
  await rich("set prompt.latex on");
  await rich("off");
  assert.deepEqual(await emit(), []);
  await rich("on");
  assert.equal((await emit()).length, 1);
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  assert.equal(tui.Markdown.prototype.render, original);
  for (const mode of ["json", "print", "rpc"]) {
    await session.bindExtensions({ mode, onError: (error) => errors.push(error) });
    assert.equal(tui.Markdown.prototype.render, original);
    assert.deepEqual(await emit(), []);
  }
  assert.deepEqual(errors, []);
});
