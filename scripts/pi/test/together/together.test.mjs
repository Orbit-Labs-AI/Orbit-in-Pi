import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { noisePng } from "../../../../Pi/pi-rich-content/test/support/visual-fixtures.mjs";
import { readJson, readLines } from "../../testkit/files.mjs";
import { textOf } from "../../testkit/model.mjs";
import { until } from "../../testkit/wait.mjs";
import { together, hasFooter, e2e, bundle } from "./fixture.mjs";

const errors =
  /\b(?:Warning|Error):|(?:shortcut|command).*conflict|already (?:registered|in use)|extension .+error:|failed to load/i;
const data = (pi, type) =>
  pi
    .session("work")
    .filter((entry) => entry.customType === type)
    .map((entry) => entry.data);
const runs = (pi) => data(pi, "orbit.pi-metrics.activity.v3").filter((run) => run.aborted === false);
const records = (pi) => data(pi, "orbit.pi-metrics.v3");
const quiet = (view) => !view.includes("Working") && !view.includes("Compacting");
/** The regular mode draws from the changed row down: one look can fall between two frames, before the footer is back. */
const footerOnce = async (ui) => {
  const visible = () => ui.rows.join("\n");
  const once = (view) => ["◷ TTFT", "◫ CTX"].every((text) => view.split(text).length === 2);
  await ui.see(() => once(visible()), "each line of the footer once", 5000);
  assert.doesNotMatch(visible(), errors);
};
const paste = (ui, text) => ui.type("\x1b[200~" + text + "\x1b[201~");

test("the seven bundled plugins start quietly and offer help, native accounts and one set of tools", e2e, async (t) => {
  const { pi, open } = await together(t, {
    files: { "auth.json": { deepseek: { type: "api_key", key: "synthetic-fixture-key" } } },
  });
  const ui = open({ rows: 84 });
  const start = await ui.see(hasFooter, "the three-line footer");
  assert.doesNotMatch(start, errors);
  const entries = readJson(join(bundle(), "package.json")).pi.extensions;
  assert.equal(readdirSync(join(pi.leftovers, "jiti")).length, entries.length, "Pi translates only the entries");
  const controls = /^\[Input: ON +\] +\[Instruction: OFF\] +\[Output: OFF\] +click to toggle$/;
  const unexpected = start
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^[─ ]+$/.test(line) &&
        !line.includes("fixture") &&
        !controls.test(line) &&
        !line.includes("◷ TTFT") &&
        !line.includes("◫ CTX"),
    );
  assert.deepEqual(unexpected, []);
  assert.equal(start.split("\n").filter((line) => controls.test(line.trim())).length, 1);
  for (const name of ["rich", "metrics", "agy", "bg", "notify", "translator"]) {
    ui.send("/" + name + " help");
    const help = await ui.see(
      name === "translator" ? "/translator status|help" : "/" + name + " <subcommand>",
      name + " help",
      5000,
    );
    assert.doesNotMatch(help, errors);
  }
  // Pi Models deliberately has no /models command. It adds the next account to Pi's own /login.
  ui.send("/login");
  await ui.see("Select authentication method");
  ui.key("Down", "Enter");
  await ui.see("Select provider to configure");
  ui.type("deepseek");
  await ui.see(/DeepSeek ✓ stored\s+DeepSeek · API key 2 • not configured/);
  for (const title of ["Select provider to configure", "Select authentication method"]) {
    if (ui.screen.includes(title)) {
      ui.key("Escape");
      await ui.see((view) => !view.includes(title), "close " + title);
    }
  }
  ui.send("Only one request");
  await ui.see("Done.");
  const alerts = join(pi.agentDir, "notifications.log");
  // The file is there a moment before the program's name is in it.
  const called = () => existsSync(alerts) && readFileSync(alerts, "utf8").trim();
  assert.equal(await until(called, "Notify invokes its packaged program"), join(bundle(), "Pi/pi-notify/pi_notify.py"));
  assert.equal(pi.model.requests.length, 1);
  const names = pi.model.requests[0].tools.map((tool) => tool.function.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes("artifact") && names.includes("codemode"));
  assert.ok(!names.some((name) => name.startsWith("task_")), "task tools are deferred to codemode");
  await footerOnce(ui);
  await ui.exit();
});

test("three bundled copies of the kit share the Rex strip; nested task and MCP calls count once", e2e, async (t) => {
  const script = `const job=await tools.task_start({name:"build",command:"echo ready; exec cat"});
   const jobs=await tools.task_status({});
   const match=await tools.mcp__fixture__search({query:"together"});
   return [job.status,jobs.tasks.length,match.content[0].text];`;
  const { pi, open, layout, picture } = await together(t, {
    mcp: true,
    respond: ({ messages }) =>
      messages.at(-1).role === "user" ? { tool: "codemode", args: { code: script } } : "Build accepted.",
  });
  const ui = open();
  await ui.see(hasFooter);
  ui.send("Build");
  await ui.see(
    (view) => quiet(view) && view.includes("Build accepted.") && view.includes("● build"),
    "one live task",
    12000,
  );
  await layout("pi | bg: build");
  assert.match(textOf(pi.model.requests[1].messages.at(-1)), /\["running",1,"Local match: together"\]/);
  await until(() => runs(pi).length, "persisted metrics");
  assert.deepEqual(
    records(pi).flatMap((record) =>
      (record.scripts ?? []).flatMap(({ id }) => {
        const result = pi.session("work").find(({ message }) => message?.toolCallId === id)?.message;
        return [result.toolName, ...result.details.calls.map((call) => call.name)];
      }),
    ),
    ["codemode", "task_start", "task_status", "mcp__fixture__search"],
  );
  const commands = {
    build: ["/bg panes open", "/bg panes close", "bg: build"],
    board: ["/agy swarm board conv-together", "/agy panes close", "agy: swarm"],
    dashboard: ["/metrics pane", "/metrics pane close", "pi-metrics"],
  };
  const active = ["build"];
  const change = async (name, opening) => {
    const [start, stop] = commands[name];
    ui.send(opening ? start : stop);
    if (opening) active.push(name);
    else active.splice(active.indexOf(name), 1);
    const strip = active.map((key) => commands[key][2]).join(" / ");
    const expected = strip ? "pi | " + strip : "pi";
    await until(
      () => picture().replace(/[()]/g, "") === expected,
      () => `wanted ${expected}, got ${picture()}`,
      { timeoutMs: 10000 },
    );
  };
  // All six orders for closing three panes. In the last round keep the task open across a reload.
  for (const [index, close] of [
    ["build", "board", "dashboard"],
    ["build", "dashboard", "board"],
    ["board", "build", "dashboard"],
    ["board", "dashboard", "build"],
    ["dashboard", "build", "board"],
    ["dashboard", "board"],
  ].entries()) {
    for (const name of index % 2 ? ["dashboard", "build", "board"] : ["build", "board", "dashboard"]) {
      if (!active.includes(name)) await change(name, true);
    }
    for (const name of close) await change(name, false);
  }
  await footerOnce(ui);
  ui.send("/reload");
  await ui.see(
    (view) => view.includes("Reloaded") && view.includes("● build") && hasFooter(view),
    "the same task after reload",
  );
  ui.send("/metrics pane");
  await layout("pi | (bg: build / pi-metrics)");
  ui.send("/metrics pane close");
  await layout("pi | bg: build");
  ui.send("/bg panes close");
  await layout("pi");
  ui.send("/new");
  await ui.see(
    (view) => !view.includes("Build accepted.") && view.includes("● build") && hasFooter(view),
    "a new branch",
  );
  ui.send("/bg tasks all");
  await ui.see(/all project history[^]*● build/);
  ui.key("Escape");
  await ui.see((view) => !view.includes("Background Tasks"), "the panel closes");
  await footerOnce(ui);
  await ui.exit();
  await layout("pi");
});

test("Antigravity's local ACP turn reaches the metrics footer and its request record exactly once", e2e, async (t) => {
  const { pi, open, agy } = await together(t, {
    files: {
      "pi-antigravity/config.json": { schema: 1, accounts: { list: [{ id: "antigravity-1", label: "Fixture AGY" }] } },
      "auth.json": {
        "antigravity-1": { type: "oauth", access: "agy", refresh: "agy", expires: Number.MAX_SAFE_INTEGER },
      },
    },
    scenario: {
      database: true,
      prompts: [
        {
          match: "Use the fixture",
          updates: [{ text: "Local AGY reply." }],
          tokens: { input: 51, output: 9 },
          usage: { inputTokens: 51, outputTokens: 9 },
        },
      ],
    },
  });
  const ui = open({ args: ["--provider", "antigravity-1", "--model", "gemini-4-neon"] });
  await ui.see(hasFooter);
  ui.send("Use the fixture");
  await ui.see(/Local AGY reply\.[^]*IN 51\s+↙ OUT 9/);
  await until(() => records(pi).length, "Antigravity usage");
  assert.deepEqual(
    records(pi)
      .map(({ reply }) => pi.session("work").find(({ id }) => id === reply).message)
      .map((r) => [r.provider, r.usage.input, r.usage.output]),
    [["antigravity-1", 51, 9]],
  );
  assert.equal(agy.prompts.length, 1);
  assert.equal(pi.model.requests.length, 0);
  await footerOnce(ui);
  await ui.exit();
});

for (const mode of ["fullscreen", "regular"])
  test(`one editor, picture and footer through repeated reloads, /new and 80–200 columns (${mode})`, e2e, async (t) => {
    const { pi, open } = await together(t, {
      respond: (_, turn) =>
        turn === 1
          ? { tool: "codemode", args: { code: 'return await tools.task_start({name:"live",command:"exec cat"})' } }
          : "Rendered " + (turn - 1) + " $x^2$",
    });
    const file = join(pi.project, "diagram.png");
    writeFileSync(file, noisePng(48, 32));
    const ui = open({ mode, columns: 80, rows: 46 });
    await ui.see(hasFooter);
    for (const [index, width] of [80, 200, 80].entries()) {
      if (index) {
        ui.resize(width, 46);
        ui.send("/reload");
        await ui.see((view) => hasFooter(view) && view.includes("Reloaded"), "reload " + index);
      }
      const title = "Prompt " + index;
      ui.type(title + " $a+b$ ");
      paste(ui, file);
      const label = index === 1 ? "[Image #2]" : "[Image #1]";
      await ui.see((view) => view.includes(title) && view.includes(label + " diagram.png"), "draft " + label);
      await footerOnce(ui);
      if (width === 200) assert.match(ui.rows.join("\n"), /● live/);
      ui.key("Enter");
      await ui.see(
        (view) => view.includes("Rendered " + (index + 1)) && view.includes("\u{10eeee}") && quiet(view),
        "formula and reply",
      );
      const sent = pi.model.requests.findLast((request) => request.messages.at(-1).role === "user").messages.at(-1);
      assert.ok(textOf(sent).includes(label), "the model sees the same number across /reload and /new");
      assert.equal(sent.content.filter((part) => part.type === "image_url").length, 1);
      await footerOnce(ui);
      if (index === 1) {
        ui.send("/new");
        await ui.see(
          (view) =>
            hasFooter(view) &&
            view.includes("New session started") &&
            !ui.rows.some((line) => line.includes("Rendered 2")),
          "new session ready",
        );
      }
    }
    assert.equal(pi.model.requests.length, 4);
    await ui.exit();
  });

test(
  "guarded results are safe in the transcript, renderer and model; only the model can show an artifact",
  e2e,
  async (t) => {
    const key = "synthetic-" + randomUUID();
    const turns = [
      { tool: "read", args: { path: "result.md" } },
      {
        tool: "codemode",
        args: { code: 'try { await tools.artifact({html:"<p>Not a page</p>"}) } catch { return "model only" }' },
      },
      { tool: "artifact", args: { title: "Local page", html: "<h1>Visible next to Pi</h1>" } },
      "Everything rendered.",
    ];
    const { pi, open } = await together(t, {
      files: { "auth.json": { deepseek: { type: "api_key", key } } },
      respond: (_, i) => turns[i - 1],
    });
    writeFileSync(join(pi.project, "result.md"), "# Example\n\nThe stored value is " + key);
    const ui = open();
    await ui.see(hasFooter);
    ui.send("Show the result");
    const screen = await ui.see(
      (view) => quiet(view) && /Everything rendered\./.test(view) && /│ Local page .*Close/.test(view),
      "artifact beside the chat",
    );
    const results = pi.model.requests.at(-1).messages.filter((message) => message.role === "tool");
    assert.equal(results.length, 3);
    assert.match(textOf(results[0]), /redacted: deepseek credential/);
    assert.match(textOf(results[1]), /model only/);
    assert.match(textOf(results[2]), /No errors/);
    if (!screen.includes("redacted: deepseek credential")) {
      ui.key("C-o");
      await ui.see(/redacted: deepseek credential/, "the same result is redacted on screen", 5000);
    }
    assert.ok(
      ![screen, ui.screen, JSON.stringify(pi.model.requests), readFileSync(pi.sessionFile("work"), "utf8")].some(
        (text) => text.includes(key),
      ),
      "no synthetic account value escaped the guard",
    );
    await footerOnce(ui);
    ui.clickOn("Close");
    await ui.exit();
  },
);

test("uninstalling Metrics restores Pi's own footer without removing another command or renderer", e2e, async (t) => {
  const { pi, open } = await together(t);
  const ui = open({ rows: 84 });
  await ui.see(hasFooter);
  ui.send("/metrics uninstall");
  await ui.see("Disable Pi Metrics in");
  ui.key("Enter");
  await ui.see((view) => view.includes("Reloaded") && !hasFooter(view), "only the metrics footer disappears");
  assert.deepEqual(pi.settings.packages, [{ source: bundle(), extensions: ["-Pi/pi-metrics/index.ts"] }]);
  assert.equal(existsSync(join(pi.agentDir, "pi-metrics")), false);
  ui.send("/bg status");
  await ui.see("0 running tasks", "bg is available", 4000);
  ui.send("/agy help");
  await ui.see("/agy <subcommand>");
  ui.send("/translator status");
  await ui.see("Thinking: requested");
  ui.send("/notify test");
  await ui.see("macOS was asked to notify you");
  ui.send("Still here");
  await ui.see("Done.");
  assert.ok(pi.model.requests.at(-1).tools.some((tool) => tool.function.name === "artifact"));
  await ui.exit();
});

test("a Pi with all seven plugins ends soon after Ctrl+D, also when Rex no longer answers", e2e, async (t) => {
  const { pi, open, layout } = await together(t);
  const ui = open();
  await ui.see(hasFooter);
  ui.send("/metrics pane");
  await layout("pi | pi-metrics");
  ui.send("/agy swarm board conv-together");
  await layout("pi | (pi-metrics / agy: swarm)");
  pi.program("rex", "#!/bin/sh\nexec sleep 30\n");
  await ui.exit(5000);
});

test("a rejected extension and a failing hook leave the bundle usable", e2e, async (t) => {
  const { pi, open } = await together(t);
  const load = join(pi.bin, "load.ts"),
    hook = join(pi.bin, "hook.ts");
  writeFileSync(load, 'throw new Error("fixture load failure");');
  writeFileSync(
    hook,
    'export default function(pi){pi.on("before_agent_start",()=>{throw new Error("fixture hook failure")})}',
  );
  const ui = open({ args: ["-e", hook] });
  await ui.see(hasFooter);
  writeFileSync(join(pi.agentDir, "settings.json"), JSON.stringify({ ...pi.settings, extensions: [load] }));
  ui.send("/reload");
  // Terminal.see normally fails immediately on the very diagnostic this test is waiting for.
  const see = (text) =>
    until(
      () => ui.screen.includes(text),
      () => text + " in " + ui.screen,
      { timeoutMs: 10000 },
    );
  await see("fixture load failure");
  await until(
    () => hasFooter(ui.screen),
    () => "Metrics in spite of the bad extension: " + ui.screen,
  );
  ui.send("Still here after the hook");
  await see("fixture hook failure");
  await see("Done.");
  assert.equal(pi.model.requests.length, 1);
  assert.ok(pi.model.requests[0].tools.some(({ function: tool }) => tool.name === "artifact"));
  ui.send("/bg help");
  await see("/bg <subcommand>");
  await ui.exit();
});

test(
  "the packaged factories never claim one another's commands, keys, tools, entry types or UI slots",
  e2e,
  async (t) => {
    const root = bundle();
    const manifest = readJson(join(root, "package.json"));
    const entries = Object.fromEntries(manifest.pi.extensions.map((path) => [path, join(root, path)]));
    const { pi, open } = await together(t, {
      installed: [],
      env: { ORBIT_TEST_ENTRIES: JSON.stringify(entries) },
      respond: (_, i) =>
        i === 1
          ? { tool: "codemode", args: { code: 'return await tools.task_start({name:"observer",command:"exec cat"})' } }
          : "Observing.",
    });
    const ui = open({ args: ["-e", fileURLToPath(new URL("./observe.ts", import.meta.url))] });
    const declared = () => readLines(join(pi.project, "claims.jsonl"));
    const starts = () => declared().filter((entry) => entry.kind === "started").length;
    for (const [index, cmd] of ["", "/reload", "/reload", "/new"].entries()) {
      if (cmd) ui.send(cmd);
      await ui.see((view) => hasFooter(view) && starts() === index + 1, "the next session starts", 10000);
      await footerOnce(ui);
    }
    ui.send("/bg status");
    await ui.see("0 running tasks");
    ui.send("/translator help");
    await ui.see("/translator status|help");
    ui.send("Inspect the status line");
    await ui.see((view) => view.includes("Observing.") && view.includes("● observer"), "the active task");
    const seen = new Map();
    const each = new Set();
    let released = 0;
    for (const { owner, kind, name } of declared()) {
      if (owner === "probe") {
        if (kind === "released") {
          assert.equal(name, true, "all class hooks are back to their original methods");
          released++;
        }
        if (kind === "started") {
          for (const claim of [
            "registerCommand:metrics",
            "registerCommand:rich",
            "registerCommand:bg",
            "registerCommand:translator",
            "registerCommand:notify",
            "registerTool:artifact",
            "registerTool:task_start",
            "registerEntryRenderer:orbit.lifecycle.changelog.v1",
          ])
            assert.ok(each.has(claim), claim + " missing after " + name);
          each.clear();
        }
        if (kind === "installed") assert.equal(name, true, "the new session owns each class hook");
        continue;
      }
      const label = kind + ":" + name;
      if (
        [
          "registerEntryRenderer",
          "registerMessageRenderer",
          "registerCommand",
          "registerShortcut",
          "registerTool",
        ].includes(kind)
      ) {
        assert.ok(!each.has(label), label + " registered twice in a session");
        each.add(label);
      }
      if (seen.has(label)) assert.equal(seen.get(label), owner, label);
      seen.set(label, owner);
    }
    for (const label of [
      "registerCommand:rich",
      "registerCommand:bg",
      "registerCommand:metrics",
      "registerCommand:agy",
      "registerCommand:translator",
      "registerCommand:notify",
      "registerTool:artifact",
      "registerTool:task_start",
      "registerFlag:pi-models-uninstall",
      "setFooter:singleton",
    ])
      assert.ok(seen.has(label), label);
    assert.equal(released, 3);
    assert.deepEqual(new Set(seen.values()), new Set(manifest.pi.extensions));
    assert.ok([...seen.keys()].filter((key) => key.startsWith("registerShortcut:")).length >= 5);
    assert.ok([...seen.keys()].some((key) => key.startsWith("setWidget:")));
    assert.ok([...seen.keys()].some((key) => key.startsWith("setStatus:")));
    await ui.exit();
  },
);
