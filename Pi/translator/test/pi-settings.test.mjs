import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { translatorStatus } from "../pi/controls.mjs";
import { createSettingsPanel } from "../pi/settings.mjs";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* Host-independent tests remain available without Pi. */
  }
}

test(
  "Pi compact settings use native controls with on-demand help",
  {
    skip: !sdkPath && "Pi SDK not installed; set PI_SDK_PATH to test native settings",
  },
  async (t) => {
    const ui = await import(new URL("../../pi-tui/dist/index.js", pathToFileURL(sdkPath)).href);
    const { stripTerminalSequences, visibleWidth, CURSOR_MARKER } = ui;
    const harness = () => {
      const h = {
        config: {
          enabled: true,
          appendLanguageInstruction: false,
          outputEnabled: false,
          provider: null,
          model: null,
          thinkingLevel: "medium",
        },
        locked: false,
        unavailable: false,
        changes: [],
        shortcuts: [],
        closed: 0,
        renders: 0,
        colors: { accent: 35, text: 37, muted: 90, dim: 90, success: 32, warning: 33 },
        models: [
          { provider: "fixture", id: "session", name: "Session model", reasoning: true },
          { provider: "fixture", id: "plain", name: "Non-reasoning model", reasoning: false },
        ],
      };
      h.ctx = {
        model: h.models[0],
        modelRegistry: {
          find: (provider, id) => h.models.find((model) => model.provider === provider && model.id === id),
        },
      };
      h.panel = createSettingsPanel(
        { requestRender: () => h.renders++ },
        {
          fg: (color, text) => `\x1b[${h.colors[color]}m${text}\x1b[39m`,
        },
        ui.getKeybindings(),
        {
          getState: () =>
            h.unavailable
              ? undefined
              : { config: h.config, locked: h.locked, translator: translatorStatus(h.ctx, h.config) },
          getModels: () => h.models,
          onChange(field, value) {
            h.changes.push({ field, value });
            if (field === "model")
              [h.config.provider, h.config.model] = value === "follow" ? [null, null] : value.split("/");
            else h.config[field] = field === "thinkingLevel" ? value : value === "on";
          },
          onClose: () => h.closed++,
          shortcutKeys: ["ctrl+alt+t", "ctrl+alt+c"],
          onShortcut: (key) => h.shortcuts.push(key),
        },
        ui,
      );
      h.panel.focused = true;
      h.lines = (width = 80) => h.panel.render(width).map(stripTerminalSequences);
      h.text = (width = 80) => h.lines(width).join("\n");
      h.click = (label, width = 80) => {
        const lines = h.lines(width),
          y = lines.findIndex((line) => line.includes(label));
        assert.ok(y >= 0, `${label} is visible`);
        const event = {
          x: visibleWidth(lines[y].slice(0, lines[y].indexOf(label))),
          y,
          width,
          height: lines.length,
          button: "left",
        };
        for (const type of ["press", "release", "click"]) {
          h.panel.handleMouse({ ...event, type });
          h.panel.render(width);
        }
      };
      return h;
    };

    await t.test("default view is nine lines with distinct switches and no explanatory footer", () => {
      const h = harness();
      assert.deepEqual(
        h.lines().map((line) => line.trimEnd()),
        [
          "Translator · this branch",
          "",
          "› Input        [ ON  ]",
          "  Instruction  [ OFF ]",
          "  Output       [ OFF ]",
          "  Model        Follow session · fixture/session",
          "  Thinking     medium",
          "",
          "  ↑↓ move · Enter/Space change · ? help · Esc close",
        ],
      );
      assert.match(h.panel.render(80)[2], /\x1b\[32m\[ ON  \]/);
      assert.match(h.panel.render(80)[3], /\x1b\[90m\[ OFF \]/);
      assert.equal(h.changes.length, 0);
    });

    await t.test("help is contextual, reversible and does not change settings or consume model search", () => {
      const h = harness();
      h.panel.handleInput("?");
      assert.match(h.text(), /Translate Chinese prompts/);
      assert.match(h.text(), /Ctrl\+Alt\+C cancels/);
      assert.match(h.text(), /\? less/);
      h.panel.handleInput("\x1b[B");
      assert.match(h.text(), /Append the English-reasoning/);
      assert.doesNotMatch(h.text(), /Translate Chinese prompts/);
      h.panel.handleInput("?");
      assert.equal(h.lines().length, 9);
      assert.equal(h.changes.length, 0);
      h.click("Model");
      assert.match(h.text(), /Translator · Model/);
      assert.ok(h.panel.render(80).some((line) => line.includes(CURSOR_MARKER)));
      h.panel.handleInput("?");
      assert.match(h.text(), /> \?/);
      assert.doesNotMatch(h.text(), /Translator only|\? less/);
      h.panel.handleInput("\x1b");
      assert.equal(h.closed, 0, "Esc returns from the picker, not from the whole panel");
      assert.equal(h.lines().length, 9);
      h.panel.handleInput("\x1b");
      assert.equal(h.closed, 1);
    });

    await t.test("help accepts shifted CSI-u question marks without swallowing modified shortcuts", () => {
      const h = harness();
      for (const key of ["?", "\x1b[63u", "\x1b[47:63;2u", "\x1b[63;2u"]) {
        h.panel.handleInput(key);
        assert.match(h.text(), /\? less/, JSON.stringify(key));
        h.panel.handleInput(key);
        assert.equal(h.lines().length, 9);
      }
      h.panel.handleInput("\x1b[47:63;6u"); // Ctrl+Shift+/ is not plain help.
      assert.equal(h.lines().length, 9);
      assert.equal(h.changes.length, 0);
    });

    await t.test("non-editing search keys preserve the preselected model", () => {
      for (const key of ["\x1b[C", "\x1b[D", "\x7f", "\x1b[3~"]) {
        const h = harness();
        h.config.provider = "fixture";
        h.config.model = "plain";
        h.click("Model");
        h.panel.handleInput(key);
        h.panel.handleInput("\r");
        assert.equal(h.config.model, "plain", JSON.stringify(key));
      }
    });

    await t.test("clicking the first search character edits at that character, not after the prompt", () => {
      const h = harness();
      h.click("Model");
      h.panel.handleInput("plain");
      h.click("plain");
      h.panel.handleInput("x");
      assert.match(h.text(), /xplain/);
      assert.equal(h.changes.length, 0);
    });

    await t.test("inline effective thinking stays visible without breaking native value cycling", () => {
      const h = harness();
      h.config.thinkingLevel = "max";
      assert.match(h.text(), /Thinking\s+max → high/);
      h.panel.handleInput("\x1b[A"); // Wrap to Thinking.
      h.panel.handleInput("?");
      assert.match(h.text(), /requested max · effective high \(clamped to model support\)/);
      h.panel.handleInput("?");
      for (const level of ["low", "medium", "high", "xhigh", "max"]) {
        h.panel.handleInput(" ");
        assert.equal(h.config.thinkingLevel, level);
      }
      h.config.model = "plain";
      h.config.provider = "fixture";
      assert.match(h.text(), /Model\s+fixture\/plain/);
      assert.match(h.text(), /Thinking\s+max → off/);
      h.panel.handleInput("?");
      assert.match(h.text(), /non-reasoning model/);
      h.config.model = "removed";
      h.panel.handleInput("?");
      assert.match(h.text(), /Model\s+fixture\/removed · unavailable/);
      assert.match(h.text(), /Thinking\s+max → unavailable/);
      assert.equal(h.lines().length, 9);
    });

    await t.test("mouse targets match the shorter header in both settings and model picker", () => {
      const h = harness();
      h.click("Translator");
      assert.equal(h.changes.length, 0, "The title is not a toggle");
      h.click("Input");
      assert.equal(h.config.enabled, false);
      h.click("Instruction");
      assert.equal(h.config.appendLanguageInstruction, true);
      h.click("Output");
      assert.equal(h.config.outputEnabled, true);
      h.click("? help");
      assert.equal(h.changes.length, 3, "The keyboard hint is not a setting");
      h.click("Model");
      h.click("fixture/plain");
      assert.equal(h.config.model, "plain");
      h.click("Thinking");
      assert.equal(h.config.thinkingLevel, "high");
      h.panel.handleInput("\x1b[99;7u");
      assert.deepEqual(h.shortcuts, ["ctrl+alt+c"]);
      h.panel.handleMouse({ type: "click", button: "left", x: 90, y: 2, width: 120 });
      assert.equal(h.changes.length, 5, "Blank space beyond the compact panel is not clickable");
    });

    await t.test("locked and unavailable states remain explicit and inert", () => {
      const h = harness();
      h.locked = true;
      assert.match(h.text(), /Input\s+\[ LOCKED \]/);
      h.click("Input");
      h.panel.handleInput(" ");
      assert.equal(h.changes.length, 0);
      h.panel.handleInput("?");
      assert.match(h.text(), /TRANSLATOR_DISABLE=1/);
      h.click("Output");
      assert.equal(h.config.outputEnabled, true);
      h.unavailable = true;
      assert.match(h.text(), /settings unavailable · Esc to close/);
      h.panel.handleInput("\r");
      assert.equal(h.changes.length, 1);
      h.panel.handleInput("\x1b");
      assert.equal(h.closed, 1);
    });

    await t.test("narrow widths, Unicode, theme changes, search focus and disposal stay safe", () => {
      const h = harness();
      h.ctx.model = { ...h.models[0], id: "模型/🪐/" + "very-long-model-".repeat(8) };
      for (const help of [false, true]) {
        if (help) h.panel.handleInput("?");
        for (const width of [1, 2, 8, 15, 25, 55, 80, 120]) {
          assert.ok(
            h.panel.render(width).every((line) => visibleWidth(line) <= Math.min(width, 80)),
            `Width ${width}, help ${help}`,
          );
        }
      }
      assert.deepEqual(h.panel.render(0), []);
      h.colors.accent = 36;
      h.panel.invalidate();
      assert.match(h.panel.render(80)[2], /\x1b\[36m› /);
      h.click("Model");
      for (const width of [1, 2, 8, 25, 55, 80, 120]) {
        assert.ok(
          h.panel.render(width).every((line) => visibleWidth(line) <= Math.min(width, 80)),
          `Picker width ${width}`,
        );
      }
      h.panel.focused = false;
      assert.ok(h.panel.render(80).every((line) => !line.includes(CURSOR_MARKER)));
      h.panel.focused = true;
      assert.ok(h.panel.render(80).some((line) => line.includes(CURSOR_MARKER)));
      h.panel.dispose();
      const renders = h.renders;
      h.panel.handleInput("\r");
      h.panel.handleMouse({ type: "click", button: "left", x: 2, y: 2, width: 80 });
      h.panel.update();
      assert.deepEqual(h.panel.render(80), []);
      assert.equal(h.changes.length, 0);
      assert.equal(h.renders, renders);
    });
  },
);
