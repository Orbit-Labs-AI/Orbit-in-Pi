import assert from "node:assert/strict";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyPlan, buildPlan } from "../scripts/install.mjs";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* Unit tests remain runnable without Pi. */
  }
}

test(
  "real Pi TUI: installed below-editor toggles respond to raw mouse events without stealing the draft",
  {
    skip: !sdkPath && "Pi SDK not installed; set PI_SDK_PATH to run TUI integration",
    timeout: 30000,
  },
  async (t) => {
    const sdkUrl = pathToFileURL(sdkPath);
    const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, initTheme } =
      await import(sdkUrl.href);
    const { Container, Text, TuiAltScreen, CURSOR_MARKER, getKeybindings, stripTerminalSequences, visibleWidth } =
      await import(new URL("../../pi-tui/dist/index.js", sdkUrl).href);
    const { createChatViewport } = await import(new URL("./modes/interactive/chat-viewport.js", sdkUrl).href);
    const { InteractiveMode } = await import(new URL("./modes/interactive/interactive-mode.js", sdkUrl).href);
    initTheme("dark");
    const dir = mkdtempSync(join(tmpdir(), "translation-tui-integration-"));
    const previousConfig = process.env.TRANSLATOR_CONFIG;
    const previousDisable = process.env.TRANSLATOR_DISABLE;
    process.env.TRANSLATOR_CONFIG = join(dir, "translate.json");
    delete process.env.TRANSLATOR_DISABLE;
    writeFileSync(process.env.TRANSLATOR_CONFIG, "{}");
    const terminal = {
      columns: 100,
      rows: 24,
      kittyProtocolActive: true,
      start(onInput, onResize) {
        this.input = onInput;
        this.resize = onResize;
      },
      stop() {},
      write() {},
      hideCursor() {},
      showCursor() {},
      moveBy() {},
      clearLine() {},
      clearFromCursor() {},
      clearScreen() {},
      setTitle() {},
      setProgress() {},
    };
    const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
    const below = new Container();
    const document = new Text("Fixture transcript\n".repeat(100), 0, 0);
    let draft = "保留这个草稿";
    const editor = new Text(`Composer draft: ${draft}`, 0, 1);
    editor.getText = () => draft;
    const setEditorText = editor.setText.bind(editor);
    editor.setText = (text) => {
      draft = text;
      setEditorText(`Composer draft: ${text}`);
    };
    const typed = [];
    editor.handleInput = (text) => typed.push(text);
    const editorSlot = new Container();
    editorSlot.addChild(editor);
    const viewport = createChatViewport({
      document,
      editor: editorSlot,
      widgetsBelow: below,
      pendingMessages: new Container(),
      status: new Container(),
      footer: new Text("Fixture footer", 0, 0),
    });
    tui.setLayoutRoot(viewport.root);
    tui.setFocus(editor);
    const theme = {
      fg: (_color, text) => `\x1b[32m${text}\x1b[39m`,
      bg: (_color, text) => `\x1b[48;5;235m${text}\x1b[49m`,
    };
    // Run the host's actual custom-dialog mounting/restoration, not a replica.
    // The surrounding terminal/editor and status sink remain synthetic.
    const mode = Object.assign(Object.create(InteractiveMode.prototype), {
      ui: tui,
      editor,
      editorContainer: editorSlot,
      keybindings: getKeybindings(),
      extensionDialogs: [],
      programStatus: { setBlocked() {} },
    });
    let widget, session, panel;
    const errors = [],
      notices = [];
    const uiContext = {
      theme,
      notify: (...args) => notices.push(args),
      setStatus() {},
      setWidget(key, factory, options) {
        assert.equal(key, "translation-controls");
        widget?.dispose();
        below.clear();
        widget = undefined;
        if (factory) {
          assert.equal(options.placement, "belowEditor");
          widget = factory(tui, theme);
          below.addChild(widget);
        }
        tui.requestRender();
      },
      setEditorText: () => assert.fail("No editor replacement"),
      custom(factory, options) {
        return mode.showExtensionCustom((hostTui, hostTheme, keybindings, done) => {
          const component = (panel = factory(hostTui, hostTheme, keybindings, (value) => {
            if (panel === component) panel = undefined;
            done(value);
          }));
          return component;
        }, options);
      },
    };
    const screen = () => {
      tui.renderNow();
      return tui.getScreenLines().map(stripTerminalSequences);
    };
    const locate = (label) => {
      const lines = screen();
      const y = lines.findIndex((line) => line.includes(label));
      assert.ok(y >= 0, `${label} is visible:\n${lines.join("\n")}`);
      return { x: visibleWidth(lines[y].slice(0, lines[y].indexOf(label))), y };
    };
    const mouse = (point, release = false, button = 0) =>
      terminal.input(`\x1b[<${button};${point.x + 1};${point.y + 1}${release ? "m" : "M"}`);
    const click = (label) => {
      const point = locate(label);
      const before = session.sessionManager.getEntries().length;
      mouse(point);
      tui.renderNow();
      assert.equal(session.sessionManager.getEntries().length, before, "Mouse-down does not toggle");
      mouse(point, true);
      assert.equal(tui.getFocusedComponent(), editor);
      return screen();
    };
    try {
      // Copy only public source, never personal config/history. Start with a
      // legacy controller cached by static ESM imports, then upgrade in-process.
      const source = fileURLToPath(new URL("..", import.meta.url));
      const sourceRoot = join(dir, "hook checkout");
      for (const directory of ["pi", "shared"]) {
        mkdirSync(join(sourceRoot, directory), { recursive: true });
        for (const file of readdirSync(join(source, directory))) {
          if (/\.(?:mjs|ts)$/.test(file))
            copyFileSync(join(source, directory, file), join(sourceRoot, directory, file));
        }
      }
      cpSync(join(source, "src"), join(sourceRoot, "src"), { recursive: true, dereference: true });
      for (const file of ["control.mjs", "config.example.json", "package.json"])
        copyFileSync(join(source, file), join(sourceRoot, file));
      const entryPath = join(sourceRoot, "pi/index.ts");
      const controlsPath = join(sourceRoot, "pi/controls.mjs");
      const currentEntry = readFileSync(entryPath, "utf8");
      const currentControls = readFileSync(controlsPath, "utf8");
      writeFileSync(
        entryPath,
        currentEntry.replace(/const (\{[^\n]+\}) = require\(("[^\n"]+")\);/g, "import $1 from $2;"),
      );
      writeFileSync(
        controlsPath,
        `
      import { loadConfig } from "../shared/core.mjs";
      export function createControls(pi) {
        pi.registerCommand("legacy-translation-probe", { description: "Legacy controller", handler: async () => {} });
        return { getConfig: () => loadConfig() };
      }
    `,
      );
      const agentDir = join(dir, "pi agent");
      applyPlan(
        buildPlan(["pi"], {
          home: dir,
          piDir: agentDir,
          env: { TRANSLATOR_CONFIG: process.env.TRANSLATOR_CONFIG },
          sourceRoot,
        }),
      );
      const installed = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
      const settings = SettingsManager.inMemory({
        ...installed,
        retry: { enabled: false },
        compaction: { enabled: false },
      });
      const loader = new DefaultResourceLoader({
        cwd: dir,
        agentDir,
        settingsManager: settings,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      });
      const runtime = await ModelRuntime.create({
        authPath: join(dir, "auth.json"),
        modelsPath: null,
        modelsStorePath: join(dir, "models-store.json"),
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      runtime.registerProvider("widget-test", {
        baseUrl: "http://127.0.0.1:1/v1",
        api: "openai-completions",
        apiKey: "local-test-only",
        models: [
          {
            id: "test",
            name: "No-call fixture",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
          {
            id: "reasoner",
            name: "Reasoning fixture",
            reasoning: true,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
        ],
      });
      const manager = SessionManager.create(dir, join(dir, "sessions"));
      // Seed a finalized fixture turn so Pi persists later custom entries normally.
      manager.appendMessage({ role: "user", content: "Fixture input", timestamp: Date.now() });
      const rootId = manager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "Fixture answer" }],
        api: "openai-completions",
        provider: "widget-test",
        model: "test",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      });
      const open = async (sessionManager) => {
        session?.dispose();
        await loader.reload();
        assert.deepEqual(loader.getExtensions().errors, []);
        assert.equal(loader.getExtensions().extensions.length, 1);
        ({ session } = await createAgentSession({
          cwd: dir,
          agentDir,
          modelRuntime: runtime,
          model: runtime.getModel("widget-test", "test"),
          noTools: "all",
          resourceLoader: loader,
          sessionManager,
          settingsManager: settings,
        }));
        // Any unintended completion fails locally, without contacting a provider.
        runtime.streamSimple = () => assert.fail("Toggles must not make model calls");
        await session.bindExtensions({ mode: "tui", uiContext, onError: (error) => errors.push(error) });
      };
      await open(manager);
      tui.start();
      const messages = structuredClone(session.messages);

      await t.test("live upgrade replaces a natively cached legacy controller without restarting Pi", async () => {
        assert.equal(widget, undefined);
        assert.ok(loader.getExtensions().extensions[0].commands.has("legacy-translation-probe"));
        writeFileSync(controlsPath, currentControls);
        writeFileSync(entryPath, currentEntry);
        await session.reload();
        assert.ok(widget, "Reload must replace the cached legacy .mjs controller and mount the new bar");
        assert.match(screen().join("\n"), /Input: ON .*Instruction: OFF.*Output: OFF/);
        assert.equal(loader.getExtensions().extensions[0].commands.has("legacy-translation-probe"), false);
        assert.deepEqual(errors, []);
      });

      await t.test("real chat dock routes press/release to the bar, once, and preserves editor focus", () => {
        assert.ok(locate("Input:").y > locate("Composer draft").y);
        assert.ok(locate("Input:").y < locate("Fixture footer").y);
        const before = manager.getEntries().length;
        assert.match(click("Instruction:").join("\n"), /Instruction: ON /);
        assert.equal(manager.getEntries().length, before + 1);
        assert.equal(manager.getLeafEntry().data.appendLanguageInstruction, true);
        assert.match(click("Output:").join("\n"), /Output: ON /);
        terminal.input("continue typing");
        assert.deepEqual(typed, ["continue typing"]);
        assert.deepEqual(session.messages, messages, "Mode entries never enter model context");
        assert.equal(notices.length, 0);
      });

      await t.test("commands and shortcuts update the same mounted widget", async () => {
        const mounted = widget;
        assert.deepEqual([...loader.getExtensions().extensions[0].commands.keys()], ["translator"]);
        await session.prompt("/translator instruction off");
        assert.match(screen().join("\n"), /Instruction: OFF/);
        const shortcut = loader.getExtensions().extensions[0].shortcuts.get("ctrl+alt+l");
        await shortcut.handler(session.extensionRunner.createContext());
        assert.match(screen().join("\n"), /Instruction: ON /);
        assert.equal(widget, mounted);
        assert.deepEqual(session.messages, messages);
      });

      await t.test(
        "native settings panel edits isolated translator settings with search, focus and thinking feedback",
        async () => {
          const mainModel = session.model,
            mainThinking = session.thinkingLevel;
          const open = session.prompt("/translator");
          await new Promise(setImmediate); // The host mounts custom components asynchronously.
          assert.ok(panel);
          assert.equal(tui.getFocusedComponent(), panel);
          assert.match(screen().join("\n"), /Translator · this branch/);
          assert.equal(
            panel.render(100).length,
            9,
            "The default panel has five controls and one hint, not a help block",
          );
          assert.match(screen().join("\n"), /Thinking\s+medium → off/);
          assert.doesNotMatch(
            panel.render(100).map(stripTerminalSequences).join("\n"),
            /requested|Main model|Changes apply/,
          );
          terminal.input("\x1b[47:63;2u"); // CSI-u Shift+/: the advertised '?' help key.
          assert.match(screen().join("\n"), /Translate Chinese prompts/);
          terminal.input("?");
          assert.equal(panel.render(100).length, 9);
          terminal.input("\x1b[99;7u"); // Kitty Ctrl+Alt+C, handled while the panel owns focus.
          assert.equal(notices.at(-1)[0], "No pending translations.");
          for (const [code, field] of [
            [116, "enabled"],
            [108, "appendLanguageInstruction"],
            [121, "outputEnabled"],
          ]) {
            terminal.input(`\x1b[${code};7u`);
            assert.equal(manager.getLeafEntry().data[field], false);
            terminal.input(`\x1b[${code};7u`);
            assert.equal(manager.getLeafEntry().data[field], true);
          }
          terminal.columns = 55;
          terminal.resize();
          assert.ok(screen().every((line) => visibleWidth(line) <= 55));
          const inputPoint = locate("Input ");
          const beforeClick = manager.getEntries().length;
          mouse(inputPoint);
          tui.renderNow();
          assert.equal(manager.getEntries().length, beforeClick);
          mouse(inputPoint, true);
          assert.equal(tui.getFocusedComponent(), panel);
          assert.equal(manager.getLeafEntry().data.enabled, false);
          terminal.columns = 100;
          terminal.resize();
          terminal.input("\x1b[B");
          terminal.input("\r");
          assert.equal(manager.getLeafEntry().data.appendLanguageInstruction, false);
          terminal.input("\x1b[B");
          terminal.input("\r");
          assert.equal(manager.getLeafEntry().data.outputEnabled, false);
          terminal.input("\x1b[B");
          terminal.input("\r");
          assert.match(screen().join("\n"), /Follow session/);
          assert.ok(
            panel.render(100).some((line) => line.includes(CURSOR_MARKER)),
            "Search receives IME cursor focus",
          );
          for (const width of [1, 2, 8, 25, 55, 100]) {
            assert.ok(
              panel.render(width).every((line) => visibleWidth(line) <= width),
              `Model picker width ${width}`,
            );
          }
          terminal.input("reasoner");
          assert.match(screen().join("\n"), /widget-test\/reasoner/);
          terminal.input("\r");
          assert.deepEqual(manager.getLeafEntry().data, { provider: "widget-test", model: "reasoner" });
          terminal.input("\x1b[B");
          for (const level of ["high", "xhigh", "max", "low", "medium", "high", "xhigh", "max"]) {
            terminal.input(" ");
            assert.equal(manager.getLeafEntry().data.thinkingLevel, level);
          }
          assert.match(screen().join("\n"), /Thinking\s+max → high/);
          terminal.input("?");
          assert.match(screen().join("\n"), /requested max · effective high \(clamped to model support\)/);
          terminal.input("?");
          for (const width of [1, 2, 8, 25, 55, 100]) {
            assert.ok(
              panel.render(width).every((line) => visibleWidth(line) <= width),
              `Panel width ${width}`,
            );
          }
          const mounted = panel;
          panel.invalidate();
          terminal.input("\x1b");
          await open;
          assert.equal(panel, undefined);
          assert.deepEqual(mounted.render(100), []);
          assert.equal(tui.getFocusedComponent(), editor);
          assert.equal(session.model, mainModel);
          assert.equal(session.thinkingLevel, mainThinking);
          assert.deepEqual(session.messages, messages);
          await session.prompt("/translator model follow");
          await session.prompt("/translator thinking medium");
          for (const setting of ["input", "instruction", "output"]) await session.prompt(`/translator ${setting} on`);
        },
      );

      assert.equal(typeof mode.pushExtensionDialog, "function", "Pi stacks extension dialogs");
      await t.test("closing Translator restores the previous native dialog, not the editor", async () => {
        const other = mode.showExtensionSelector("Other extension", ["Continue"]);
        const selector = tui.getFocusedComponent();
        const open = session.prompt("/translator");
        await new Promise(setImmediate);
        const mounted = panel;
        assert.equal(tui.getFocusedComponent(), mounted);
        assert.equal(mode.extensionDialogs.length, 2);
        terminal.input("\x1b");
        await open;
        assert.equal(panel, undefined);
        assert.deepEqual(mounted.render(100), []);
        assert.equal(tui.getFocusedComponent(), selector);
        assert.equal(mode.extensionDialogs.length, 1);
        assert.equal(editor.getText(), "保留这个草稿");
        terminal.input("\r");
        assert.equal(await other, "Continue", "The hidden dialog remains answerable");
        assert.equal(tui.getFocusedComponent(), editor);
        assert.equal(mode.extensionDialogs.length, 0);
      });

      // SDK lifecycle invalidation with the UI retained. InteractiveMode's full
      // /reload additionally resets all extension UI; it is not simulated here.
      for (const boundary of ["tree navigation", "reload"]) {
        await t.test(
          `SDK ${boundary} closes a hidden Translator panel without stealing another dialog's focus`,
          async () => {
            const leaf = manager.getLeafId();
            const open = session.prompt("/translator");
            await new Promise(setImmediate);
            const stale = panel;
            assert.equal(tui.getFocusedComponent(), stale);
            const other = mode.showExtensionSelector("Other extension", ["Continue"]);
            const selector = tui.getFocusedComponent();
            assert.notEqual(selector, stale);
            assert.equal(mode.extensionDialogs.length, 2);
            if (boundary === "reload") await session.reload();
            else await session.navigateTree(rootId, { summarize: false });
            await open;
            assert.equal(panel, undefined);
            assert.equal(tui.getFocusedComponent(), selector);
            assert.deepEqual(
              mode.extensionDialogs.map(({ component }) => component),
              [selector],
            );
            const count = manager.getEntries().length;
            stale.handleInput("\r");
            assert.equal(manager.getEntries().length, count, "Stale callbacks cannot change settings");
            assert.deepEqual(stale.render(100), []);
            assert.equal(editor.getText(), "保留这个草稿");
            terminal.input("\r");
            assert.equal(await other, "Continue");
            assert.equal(tui.getFocusedComponent(), editor);
            assert.equal(mode.extensionDialogs.length, 0);
            if (boundary === "tree navigation") await session.navigateTree(leaf, { summarize: false });
            assert.deepEqual(session.messages, messages);
          },
        );
      }

      await t.test("real layout clips/wraps safely and routes clicks after resizing and scrolling", () => {
        terminal.columns = 27;
        terminal.resize();
        assert.ok(screen().every((line) => visibleWidth(line) <= 27));
        assert.ok(locate("Output:").y > locate("Input:").y);
        assert.match(click("Output:").join("\n"), /Output: OFF/);
        const y = locate("Output:").y;
        tui.scrollToTop();
        assert.equal(locate("Output:").y, y, "The dock stays fixed while the transcript scrolls");
        assert.match(click("Output:").join("\n"), /Output: ON /);
        const before = manager.getEntries().length;
        const point = locate("Instruction:");
        mouse(point);
        mouse({ x: point.x + 1, y: point.y }, false, 32);
        mouse(point, true);
        assert.equal(manager.getEntries().length, before, "Dragging does not toggle");
        terminal.columns = 100;
        terminal.resize();
        screen();
      });

      await t.test("tree navigation, reload and disk resume restore the correct button states", async () => {
        const leaf = manager.getLeafId();
        const panelOpen = session.prompt("/translator");
        await new Promise(setImmediate);
        const stale = panel;
        await session.navigateTree(rootId, { summarize: false });
        await panelOpen;
        assert.equal(panel, undefined, "Tree navigation closes the old settings interaction");
        const count = manager.getEntries().length;
        stale.handleInput("\r");
        assert.equal(manager.getEntries().length, count);
        assert.match(screen().join("\n"), /Instruction: OFF.*Output: OFF/);
        await session.navigateTree(leaf, { summarize: false });
        assert.match(screen().join("\n"), /Instruction: ON .*Output: ON /);
        const previous = widget;
        await session.reload();
        assert.notEqual(widget, previous);
        assert.deepEqual(previous.render(100), []);
        assert.match(screen().join("\n"), /Instruction: ON .*Output: ON /);
        const file = manager.getSessionFile();
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "resume" });
        assert.equal(widget, undefined);
        await open(SessionManager.open(file));
        assert.match(screen().join("\n"), /Instruction: ON .*Output: ON /);
        assert.match(click("Instruction:").join("\n"), /Instruction: OFF/);
        assert.deepEqual(session.messages, messages);
        const entries = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
        assert.ok(entries.some((entry) => entry.type === "custom" && entry.customType === "translation-mode"));
        assert.ok(!JSON.stringify(entries.filter((entry) => entry.type === "message")).includes("translation-mode"));
      });
      await t.test(
        "subsequent source edits refresh the entire local graph, including shared config defaults",
        async () => {
          await session.navigateTree(rootId, { summarize: false });
          const widgetPath = join(sourceRoot, "pi/widget.mjs");
          const defaultsPath = join(sourceRoot, "shared/features.mjs");
          const defaults = readFileSync(defaultsPath, "utf8");
          assert.ok(defaults.includes("enabled: true,"), "The default this test edits lives in shared/features.mjs");
          writeFileSync(widgetPath, readFileSync(widgetPath, "utf8").replace("click to toggle", "updated widget"));
          const shown = /key: KEYS\[id\],\s*field,\s*label,/;
          assert.match(currentControls, shown, "The line this test edits lives in pi/controls.mjs");
          writeFileSync(
            controlsPath,
            currentControls.replace(shown, 'key: KEYS[id], field, label: label === "Output" ? "Output CN" : label,'),
          );
          writeFileSync(defaultsPath, defaults.replace("enabled: true,", "enabled: false,"));
          await session.reload();
          const lines = screen().join("\n");
          assert.match(lines, /updated widget/, "The widget implementation is fresh");
          assert.match(lines, /Output CN/, "The controller implementation is fresh");
          assert.match(lines, /Input: OFF/, "Nested shared defaults are fresh too");
          assert.match(click("Output CN").join("\n"), /Output CN: ON /);
          assert.deepEqual(session.messages, messages);
        },
      );
      assert.deepEqual(errors, []);
    } finally {
      await session?.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session?.dispose();
      tui.stop();
      if (previousConfig === undefined) delete process.env.TRANSLATOR_CONFIG;
      else process.env.TRANSLATOR_CONFIG = previousConfig;
      if (previousDisable === undefined) delete process.env.TRANSLATOR_DISABLE;
      else process.env.TRANSLATOR_DISABLE = previousDisable;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
