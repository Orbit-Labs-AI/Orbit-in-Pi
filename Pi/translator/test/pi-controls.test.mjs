import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { CONTROLS, createControls, STATE_TYPE, WIDGET_KEY } from "../pi/controls.mjs";
import { createToggleWidget } from "../pi/widget.mjs";
import { modelCalls } from "./fixtures/model-calls.mjs";

const dir = mkdtempSync(join(tmpdir(), "translation-controls-"));
const keys = ["TRANSLATOR_CONFIG", "TRANSLATOR_DISABLE"];
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
after(() => {
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
  rmSync(dir, { recursive: true, force: true });
});
const mac = process.platform === "darwin";
const defaults = mac
  ? ["ctrl+shift+n", "ctrl+shift+l", "ctrl+shift+y", "ctrl+shift+k"]
  : ["ctrl+alt+t", "ctrl+alt+l", "ctrl+alt+y", "ctrl+alt+c"];

function harness(mode = "tui", config = {}) {
  process.env.TRANSLATOR_CONFIG = join(dir, "config.json");
  process.env.TRANSLATOR_DISABLE = "0";
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify(config));
  const h = {
    entries: [],
    commands: new Map(),
    shortcuts: new Map(),
    events: new Map(),
    notices: [],
    statuses: [],
    mounts: [],
    renders: 0,
  };
  h.tui = { mode: "fullscreen", requestRender: () => h.renders++ };
  h.theme = { fg: (_color, text) => text, bg: (_color, text) => text };
  h.ctx = {
    mode,
    hasUI: mode === "tui" || mode === "rpc",
    model: { provider: "fixture", id: "session", reasoning: true },
    sessionManager: { getBranch: () => h.entries, getSessionId: () => "controls-session" },
    modelRegistry: {
      find: (provider, id) => h.models.find((model) => model.provider === provider && model.id === id),
      getAvailable: () => h.models,
      streamSimple: () => assert.fail("Settings must not call a model"),
    },
    ui: {
      notify: (...args) => h.notices.push(args),
      setStatus: (...args) => h.statuses.push(args),
      setEditorText: () => assert.fail("Do not replace the draft or input history"),
      setWidget: (key, factory, options) => {
        h.widget?.dispose();
        h.widget = factory?.(h.tui, h.theme);
        h.mounts.push({ key, options, widget: h.widget });
      },
    },
  };
  h.models = [
    h.ctx.model,
    { provider: "fixture", id: "plain", reasoning: false },
    { provider: "fixture", id: "org/reasoner", reasoning: true, thinkingLevelMap: { max: "max" } },
  ];
  h.pi = {
    setModel: () => assert.fail("Do not change the main model"),
    setThinkingLevel: () => assert.fail("Do not change main thinking"),
    appendEntry: (customType, data) => h.entries.push({ type: "custom", customType, data }),
    registerCommand: (name, value) => h.commands.set(name, value),
    registerShortcut: (name, value) => h.shortcuts.set(name, value),
    on: (name, handler) => h.events.set(name, handler),
  };
  h.modes = createControls(h.pi, {
    calls: modelCalls(h.pi),
    cancelTranslations: () => (h.cancelled = true),
    showSettings: async (_ctx, options) => {
      const result = Promise.withResolvers();
      h.panel = { ...options, onClose: result.resolve };
      options.signal.addEventListener("abort", () => result.resolve(), { once: true });
      return result.promise;
    },
    createWidget: (tui, theme, options) => {
      h.toggle = options.onToggle;
      return createToggleWidget(tui, theme, options);
    },
  });
  h.emit = (name) => h.events.get(name)({}, h.ctx);
  h.text = (width = 80) => h.widget.render(width).join("\n");
  h.target = (field, width = 80) => {
    const control = CONTROLS.find((control) => control.field === field);
    const label = width < 35 ? control.short + " " : control.label + ":";
    const lines = h.widget.render(width);
    const y = lines.findIndex((line) => line.includes(label));
    assert.ok(y >= 0, `${label} is visible at width ${width}`);
    return {
      x: lines[y].indexOf(label),
      y,
      width,
      height: lines.length,
      screenX: 0,
      screenY: 0,
      button: "left",
      shift: false,
      alt: false,
      ctrl: false,
    };
  };
  h.click = (field, width = 80) => {
    const event = h.target(field, width);
    const before = h.entries.length;
    const press = h.widget.handleMouse({ ...event, type: "press" });
    if (field === "enabled" && process.env.TRANSLATOR_DISABLE === "1") assert.equal(press, undefined);
    else assert.equal(press.handled, true);
    assert.equal(press?.focus, undefined);
    h.widget.render(width);
    h.widget.handleMouse({ ...event, type: "release" });
    assert.equal(h.entries.length, before, "Press/release alone do not toggle");
    const result = h.widget.handleMouse({ ...event, type: "click" });
    assert.equal(result?.focus, undefined);
    return result;
  };
  h.emit("session_start");
  return h;
}

test("Pi installs three toggles below the editor and replaces the duplicate footer status", () => {
  const h = harness();
  assert.equal(h.mounts.length, 1);
  assert.equal(h.mounts[0].key, WIDGET_KEY);
  assert.deepEqual(h.mounts[0].options, { placement: "belowEditor" });
  assert.match(h.text(), /\[Input: ON \].*\[Instruction: OFF\].*\[Output: OFF\]/);
  assert.match(h.text(), /click to toggle/);
  assert.deepEqual(h.statuses.at(-1), [STATE_TYPE, undefined]);
  assert.equal(h.entries.length, 0);
  assert.equal(h.notices.length, 0);
});

test("Pi mouse clicks toggle exactly one persisted mode, without focus, editor or model changes", () => {
  const h = harness();
  for (const { field } of CONTROLS) {
    const before = h.modes.getConfig(h.ctx)[field];
    assert.deepEqual(h.click(field), { handled: true, render: true });
    assert.deepEqual(h.entries.at(-1), { type: "custom", customType: STATE_TYPE, data: { [field]: !before } });
    assert.equal(h.modes.getConfig(h.ctx)[field], !before);
  }
  assert.equal(h.entries.length, 3);
  assert.match(h.text(), /Input: OFF.*Instruction: ON .*Output: ON /);
  assert.equal(h.notices.length, 0, "Clicks update the bar without transcript notification spam");
});

test("Pi commands, shortcuts and read-only status remain synchronized with the buttons", async () => {
  const h = harness();
  assert.deepEqual([...h.commands.keys()], ["translator"]);
  await h.commands.get("translator").handler("instruction on", h.ctx);
  assert.match(h.text(), /Instruction: ON /);
  await h.shortcuts.get(defaults[2]).handler(h.ctx);
  assert.match(h.text(), /Output: ON /);
  h.click("outputEnabled");
  assert.equal(h.modes.getConfig(h.ctx).outputEnabled, false);
  await h.commands.get("translator").handler("input status", h.ctx);
  assert.equal(h.entries.length, 3);
  await h.commands.get("translator").handler("input bad", h.ctx);
  assert.equal(h.entries.length, 3);
  assert.match(h.notices.at(-1)[0], /Use on, off/);
  assert.equal(h.mounts.length, 1, "State updates do not remount the widget");
});

test("Pi buttons follow the active branch, resume/reload and new sessions; stale callbacks are inert", () => {
  const h = harness();
  h.click("appendLanguageInstruction");
  const branch = h.entries;
  h.entries = [];
  h.emit("session_tree");
  assert.match(h.text(), /Instruction: OFF/);
  h.entries = branch;
  h.emit("session_tree");
  assert.match(h.text(), /Instruction: ON /);
  const oldWidget = h.widget,
    oldToggle = h.toggle;
  h.emit("session_shutdown");
  h.emit("session_shutdown");
  assert.deepEqual(oldWidget.render(80), []);
  oldToggle("outputEnabled");
  assert.equal(h.entries.length, 1);
  h.emit("session_start");
  assert.match(h.text(), /Instruction: ON /);
  oldToggle("outputEnabled");
  assert.equal(h.entries.length, 1);
  h.entries = [];
  h.emit("session_start");
  assert.match(h.text(), /Instruction: OFF/);
  h.click("outputEnabled");
  assert.equal(h.entries.length, 1);
  h.toggle("not-a-control");
  assert.equal(h.entries.length, 1);
});

test("Pi global config changes refresh at input/agent boundaries and environment-disabled input stays locked", () => {
  const h = harness();
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ enabled: false, outputEnabled: true }));
  assert.equal(h.emit("input"), undefined, "The refresh hook never consumes or transforms input");
  assert.match(h.text(), /Input: OFF.*Output: ON /);
  process.env.TRANSLATOR_DISABLE = "1";
  h.emit("agent_end");
  assert.match(h.text(), /Input: LOCKED/);
  h.click("enabled");
  assert.equal(h.entries.length, 0);
  h.click("outputEnabled");
  assert.equal(h.entries.length, 1);
  process.env.TRANSLATOR_DISABLE = "0";
  h.emit("input");
  h.click("enabled");
  assert.match(h.text(), /Input: ON /);
});

test("A branch is read once, not once per input, answer, shortcut or refresh", async () => {
  const h = harness();
  let reads = 0;
  h.ctx.sessionManager.getBranch = () => {
    reads++;
    return h.entries;
  };
  h.emit("session_tree");
  for (let turn = 0; turn < 3; turn++) {
    h.emit("input");
    assert.equal(h.modes.getConfig(h.ctx).enabled, true);
    h.emit("agent_end");
    assert.equal(h.modes.getConfig(h.ctx).outputEnabled, false);
  }
  await h.commands.get("translator").handler("output on", h.ctx);
  assert.equal(h.modes.getConfig(h.ctx).outputEnabled, true);
  assert.equal(reads, 1);
  h.entries = [];
  h.emit("session_tree");
  assert.equal(h.modes.getConfig(h.ctx).outputEnabled, false);
  assert.equal(reads, 2);
});

test("Pi config and persistence errors do not leave optimistic or stale clickable state", () => {
  const h = harness();
  const target = h.target("outputEnabled");
  writeFileSync(process.env.TRANSLATOR_CONFIG, "broken json");
  assert.doesNotThrow(() => h.emit("input"));
  assert.match(h.text(), /controls unavailable/);
  for (const type of ["press", "release", "click"]) h.widget.handleMouse({ ...target, type });
  assert.equal(h.entries.length, 0);
  h.toggle("outputEnabled");
  assert.equal(h.entries.length, 0);
  writeFileSync(process.env.TRANSLATOR_CONFIG, "{}");
  h.emit("input");
  assert.match(h.text(), /Output: OFF/);
  h.pi.appendEntry = () => {
    throw new Error("Cannot persist mode");
  };
  h.click("outputEnabled");
  assert.match(h.text(), /Output: OFF/);
  assert.match(h.notices.at(-1)[0], /Cannot persist mode/);
  h.ctx.ui.notify = () => {
    throw new Error("UI gone");
  };
  h.click("outputEnabled");
  h.ctx.ui.setStatus = () => {
    throw new Error("UI gone");
  };
  assert.doesNotThrow(() => h.emit("input"));
});

for (const mode of ["rpc", "json", "print"]) {
  test(`Pi ${mode} mode has no terminal widget and retains command behavior`, async () => {
    const h = harness(mode);
    assert.equal(h.mounts.length, 0);
    await h.commands.get("translator").handler("output on", h.ctx);
    assert.equal(h.modes.getConfig(h.ctx).outputEnabled, true);
    if (mode === "rpc") assert.match(h.statuses.at(-1)[1], /Output ON/);
    else assert.equal(h.statuses.length, 0);
    h.emit("session_shutdown");
  });
}

test("Pi keeps each switch on one line from a phone to a desktop in both terminal modes", () => {
  const h = harness();
  for (const mode of ["fullscreen", "regular"]) {
    h.tui.mode = mode;
    assert.deepEqual(h.widget.render(0), []);
    for (let width = 1; width < 128; width++) {
      const lines = h.widget.render(width);
      assert.equal(lines.length, 1, `${mode}, width ${width}`);
      assert.ok(lines[0].length <= width, `Width ${width}`);
      if (width >= 32) assert.match(lines[0], /In.*Instr.*Out/);
    }
  }
  h.tui.mode = "fullscreen";
  for (const { field } of CONTROLS) h.click(field, 32);
  assert.match(h.text(32), /In ○.*Instr ●.*Out ●/);
});

test("Pi registers the four platform shortcuts; edits in the config take effect at load and appear in help", async () => {
  assert.deepEqual([...harness().shortcuts.keys()], defaults);
  const h = harness("tui", {
    keys: { input: "ctrl+shift+j", output: "none", instruction: "bad", cancel: "ctrl+shift+u" },
  });
  assert.deepEqual([...h.shortcuts.keys()], ["ctrl+shift+j", defaults[1], "ctrl+shift+u"]);
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0][0], /keys.instruction/);
  await h.shortcuts.get("ctrl+shift+j").handler(h.ctx);
  assert.equal(h.modes.getConfig(h.ctx).enabled, false);
  await h.shortcuts.get("ctrl+shift+u").handler(h.ctx);
  assert.equal(h.cancelled, true);
  await h.commands.get("translator").handler("help", h.ctx);
  assert.ok(h.notices.at(-1)[0].includes(mac ? "⌃⇧U" : "Ctrl+Shift+U"));
  assert.ok(!h.notices.at(-1)[0].includes(mac ? "⌃⇧Y" : "Ctrl+Alt+Y"));
});

test("Malformed and duplicate shortcuts never silently bind a different action", () => {
  const h = harness("tui", { keys: { output: defaults[0], cancel: "shift+ctrl+shift+k" } });
  assert.match(h.notices[0][0], /keys.output/);
  assert.match(h.notices[0][0], /keys.cancel/);
  assert.equal(h.shortcuts.get(defaults[0]).description, "Toggle Translator Input");
  assert.match(harness("tui", { keys: "bad" }).notices[0][0], /keys must be an object/);
});

test("Pi ignores drag, modified/right clicks, padding, wheel events and stale resize coordinates", () => {
  const h = harness();
  const target = h.target("appendLanguageInstruction");
  for (const extra of [{ button: "right" }, { shift: true }, { alt: true }, { ctrl: true }, { x: 0 }, { y: 8 }]) {
    for (const type of ["press", "release", "click"]) h.widget.handleMouse({ ...target, ...extra, type });
  }
  h.widget.handleMouse({ ...target, type: "wheel", button: "none" });
  h.widget.handleMouse({ ...target, type: "press" });
  h.widget.handleMouse({ ...target, type: "drag", x: target.x + 1 });
  h.widget.handleMouse({ ...target, type: "release" });
  h.widget.handleMouse({ ...target, type: "click" });
  assert.equal(h.entries.length, 0);
  h.widget.handleMouse({ ...target, type: "press" });
  h.widget.render(25);
  h.widget.handleMouse({ ...target, type: "click" });
  assert.equal(h.entries.length, 0);
  h.click("appendLanguageInstruction", 25);
  assert.equal(h.entries.length, 1);
});

test("Pi regular mode advertises keyboard fallback; switching to fullscreen enables clicking", () => {
  const h = harness();
  h.tui.mode = "regular";
  assert.ok(h.text(110).includes(mac ? "⌃⇧N" : "Ctrl+Alt+T"));
  const target = h.target("outputEnabled");
  assert.equal(h.widget.handleMouse({ ...target, type: "press" }), undefined);
  assert.equal(h.widget.handleMouse({ ...target, type: "click" }), undefined);
  assert.equal(h.entries.length, 0);
  h.tui.mode = "fullscreen";
  h.widget.invalidate();
  h.click("outputEnabled");
  assert.equal(h.entries.length, 1);
});

test("Pi invalidation restyles at render time and disposal disables old mouse targets", () => {
  const h = harness();
  const target = h.target("outputEnabled");
  h.widget.handleMouse({ ...target, type: "press" });
  h.widget.invalidate();
  h.widget.handleMouse({ ...target, type: "click" });
  assert.equal(h.entries.length, 0);
  const colors = [];
  h.theme.fg = (color, text) => {
    colors.push(color);
    return text;
  };
  h.text();
  assert.ok(colors.includes("success") && colors.includes("muted"));
  h.widget.dispose();
  h.widget.handleMouse({ ...target, type: "click" });
  h.widget.update({ outputEnabled: true });
  assert.deepEqual(h.widget.render(80), []);
  assert.equal(h.entries.length, 0);
});

test("Pi translator settings are atomic branch patches over file defaults, including explicit follow", async () => {
  const h = harness();
  const command = (args) => h.commands.get("translator").handler(args, h.ctx);
  writeFileSync(
    process.env.TRANSLATOR_CONFIG,
    JSON.stringify({ provider: "fixture", model: "plain", thinkingLevel: "high" }),
  );
  await command("model fixture/org/reasoner");
  assert.deepEqual(h.entries.at(-1).data, { provider: "fixture", model: "org/reasoner" });
  await command("thinking max");
  assert.deepEqual(h.entries.at(-1).data, { thinkingLevel: "max" });
  await command("model follow");
  assert.deepEqual(h.entries.at(-1).data, { provider: null, model: null });
  assert.equal(h.modes.getConfig(h.ctx).model, null, "Explicit follow masks the file pin");
  const branch = [...h.entries];
  h.entries = [];
  h.emit("session_tree");
  assert.equal(h.modes.getConfig(h.ctx).model, "plain");
  assert.equal(h.modes.getConfig(h.ctx).thinkingLevel, "high");
  h.entries = branch;
  h.emit("session_tree");
  assert.equal(h.modes.getConfig(h.ctx).thinkingLevel, "max");
  await command("status");
  assert.match(h.notices.at(-1)[0], /Follow session → fixture\/session/);
  assert.match(h.notices.at(-1)[0], /requested max · effective high \(clamped/);
  h.ctx.model = h.models[1];
  h.emit("model_select");
  await command("thinking");
  assert.match(h.notices.at(-1)[0], /effective off \(non-reasoning model\)/);
  assert.equal(h.entries.length, 3, "Status/model/thinking without a value are read-only");
});

test("Pi ignores malformed state patches and rejects invalid direct syntax without persistence", async () => {
  const h = harness();
  const command = (args) => h.commands.get("translator").handler(args, h.ctx);
  await command("model fixture/plain");
  for (const data of [
    null,
    [],
    { model: "session" },
    { provider: null },
    { provider: null, model: "plain" },
    { provider: "fixture", model: "" },
    { thinkingLevel: "off" },
    { thinkingLevel: "minimal" },
    { enabled: "on" },
  ]) {
    h.entries.push({ type: "custom", customType: STATE_TYPE, data });
  }
  h.emit("session_tree");
  assert.equal(h.modes.getConfig(h.ctx).model, "plain");
  assert.equal(h.modes.getConfig(h.ctx).thinkingLevel, "medium");
  assert.equal(h.modes.getConfig(h.ctx).enabled, true);
  const count = h.entries.length;
  for (const args of [
    "model fixture/missing",
    "model plain",
    "model /plain",
    "model fixture/",
    "model follow extra",
    "thinking off",
    "thinking minimal",
    "thinking extreme",
    "status extra",
    "input maybe",
    "language on",
    "cancel",
  ]) {
    await command(args);
    assert.equal(h.entries.length, count, args);
    assert.equal(h.notices.at(-1)[1], "warning", args);
  }
  for (const level of ["low", "medium", "high", "xhigh", "max"]) {
    await command(`thinking ${level}`);
    assert.equal(h.modes.getConfig(h.ctx).thinkingLevel, level);
  }
  await command("help");
  assert.ok(h.notices.at(-1)[0].includes(mac ? "⌃⇧K" : "Ctrl+Alt+C"));
  assert.doesNotMatch(h.notices.at(-1)[0], /\/translate-cancel|\/translate-language|\/translate-output/);
});

test("Pi native panel shares live state with commands and shortcuts, without stale branch/session writes", async () => {
  for (const boundary of ["session_tree", "session_shutdown", "session_start", "identity", "id"]) {
    const h = harness();
    const open = h.commands.get("translator").handler("", h.ctx);
    const panel = h.panel;
    assert.equal(panel.getState().config.enabled, true);
    assert.equal(panel.getModels().length, 3);
    panel.onChange("thinkingLevel", "max");
    await h.shortcuts.get(defaults[2]).handler(h.ctx);
    assert.equal(panel.getState().config.outputEnabled, true);
    assert.equal(panel.getState().translator.effective, "high");
    panel.onChange("model", "fixture/plain");
    assert.equal(panel.getState().translator.effective, "off");
    if (boundary === "identity") h.ctx.sessionManager = { ...h.ctx.sessionManager };
    else if (boundary === "id") h.ctx.sessionManager.getSessionId = () => "replacement";
    else h.emit(boundary);
    const count = h.entries.length;
    panel.onChange("enabled", "off");
    panel.onChange("model", "follow");
    assert.equal(h.entries.length, count, boundary);
    assert.equal(panel.getState(), undefined);
    panel.onClose();
    await open;
  }
});

test("Pi environment lock blocks every input control while leaving other settings editable", async () => {
  const h = harness();
  const command = (args) => h.commands.get("translator").handler(args, h.ctx);
  process.env.TRANSLATOR_DISABLE = "1";
  const open = command("");
  assert.equal(h.panel.getState().locked, true);
  h.panel.onChange("enabled", "on");
  await command("input on");
  await h.shortcuts.get(defaults[0]).handler(h.ctx);
  assert.equal(h.entries.length, 0);
  h.panel.onChange("thinkingLevel", "low");
  assert.equal(h.entries.length, 1);
  h.panel.onClose();
  await open;
  process.env.TRANSLATOR_DISABLE = "0";
});

test("Pi non-terminal no-argument command displays status/help rather than opening custom UI", async () => {
  const h = harness("rpc");
  h.ctx.ui.custom = () => assert.fail("RPC cannot host custom terminal components");
  await h.commands.get("translator").handler("", h.ctx);
  assert.match(h.notices.at(-1)[0], /Translator: Input ON/);
  assert.match(h.notices.at(-1)[0], /\/translator thinking \[low\|medium\|high\|xhigh\|max\]/);
  assert.equal(h.entries.length, 0);
});

test("Pi unavailable persisted pins are reported rather than silently replaced by the main model", async () => {
  const h = harness();
  h.entries.push({ type: "custom", customType: STATE_TYPE, data: { provider: "removed", model: "pin" } });
  h.emit("session_tree");
  await h.commands.get("translator").handler("model", h.ctx);
  assert.match(h.notices.at(-1)[0], /removed\/pin → unavailable/);
  assert.match(h.notices.at(-1)[0], /effective unavailable \(model unavailable\)/);
  assert.equal(h.modes.getConfig(h.ctx).model, "pin");
  await h.commands.get("translator").handler("model follow", h.ctx);
  assert.equal(h.modes.getConfig(h.ctx).model, null);
  assert.match(h.notices.at(-1)[0], /Follow session → fixture\/session/);
});

test("Navigating while the settings library loads aborts the panel before it can mount", async () => {
  const h = harness();
  const pending = h.commands.get("translator").handler("", h.ctx);
  h.emit("session_tree");
  await pending;
  assert.equal(h.panel.signal.aborted, true);
  h.panel.onChange("model", "fixture/plain");
  h.panel.onShortcut("input");
  assert.equal(h.panel.getState(), undefined);
  assert.equal(h.entries.length, 0);
});
