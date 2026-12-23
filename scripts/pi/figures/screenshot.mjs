#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import xterm from "@xterm/headless";
import { isMain, print, runMain, toolArgument } from "../cli.mjs";
import { LoopbackModel } from "../testkit/model.mjs";
import { PiSandbox } from "../testkit/sandbox.mjs";
import { Terminal } from "../testkit/terminal.mjs";
import { DENSITY, photograph } from "./chrome.mjs";
import { readGraphics } from "./graphics.mjs";
import { CELL, screenPage, windowSize } from "./screen-page.mjs";

/** Pi draws in steps; a screen that did not change for this long is finished. */
const STILL_MS = 1500;
/** Pi's footer names the model. */
LoopbackModel.ID = "opus";

/** What `PiSandbox` expects of a test: something that cleans up at the end. */
class Cleanup {
  #tasks = [];

  after(task) {
    this.#tasks.push(task);
  }

  async run() {
    for (const task of this.#tasks.reverse()) await task();
  }
}

/** Everything Pi wrote so far, once it has been quiet for a while (or after maxMs for screens with a live clock). */
async function settled(file, { stillMs = STILL_MS, maxMs = 6000 } = {}) {
  let length = -1;
  const started = Date.now();
  for (let quietSince = started; Date.now() - quietSince < stillMs && Date.now() - started < maxMs;) {
    await delay(100);
    const now = readFileSync(file).length;
    if (now !== length) quietSince = Date.now();
    length = now;
  }
  return readFileSync(file, "utf8");
}

/**
 * Runs the real Pi with a tool and takes a picture of its terminal. A scene has `columns`, `rows`, `title`, what the
 * local model says (`respond`, see LoopbackModel), `prepare(pi)` for files, and `act(ui, pi)` for what the user does.
 */
async function shoot(
  toolDir,
  { act, columns, folder, prepare, respond, rows, settings, title, ...scene },
  theme,
  target,
  { dump = false } = {},
) {
  const cleanup = new Cleanup();
  const shortBase = process.env.ORBIT_SCREEN_TMP ?? "/tmp/h";
  mkdirSync(shortBase, { recursive: true, mode: 0o700 });
  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = shortBase;
  cleanup.after(() => {
    if (prevTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prevTmp;
    try {
      rmdirSync(shortBase);
    } catch {}
  });
  const files = mkdtempSync(join(tmpdir(), "s-"));
  cleanup.after(() => rmSync(files, { recursive: true, force: true }));
  const { settings: sandboxSettings, env: sandboxEnv, model: sandboxModel, ...sandboxRest } = scene.sandbox ?? {};
  try {
    const pi = await PiSandbox.create(cleanup, {
      tools: [toolDir],
      respond,
      ...sandboxRest,
      settings: { theme, ...settings, ...sandboxSettings },
      env: { TERM: "xterm-ghostty", TERM_PROGRAM: "ghostty", ...scene.env, ...sandboxEnv },
      model: { input: ["text", "image"], ...scene.model, ...sandboxModel },
    });
    const cwd = join(pi.home, folder ?? "project");
    mkdirSync(cwd, { recursive: true });
    await prepare?.(cwd, pi);
    const output = join(files, "output");
    writeFileSync(output, "");
    // Pi waits behind `read` until its output is recorded from the first byte.
    const launch = [
      "/bin/sh",
      "-c",
      'read _; exec "$0" "$@"',
      process.execPath,
      ...pi.arguments({ session: "screen" }),
    ];
    const command = [...launch, "--tui-mode", "fullscreen"];
    const ui = Terminal.start(cleanup, { command, env: pi.env, cwd, columns, rows });
    ui.tmux("pipe-pane", "-O", "-t", "pi:0.0", `cat >> '${output}'`);
    ui.key("Enter");
    await ui.see(LoopbackModel.ID, "the name of the model");
    // The answer to Pi's question for the size of a cell: pictures come in the density of the screenshot.
    ui.type(`\x1b[6;${CELL.height * DENSITY};${CELL.width * DENSITY}t`);
    await act(ui, cwd, pi);
    const terminal = new xterm.Terminal({
      cols: columns,
      rows,
      allowProposedApi: true,
      scrollback: 0,
      logLevel: "off",
    });
    const graphics = await readGraphics(await settled(output, { stillMs: scene.stillMs, maxMs: scene.maxMs }), {
      write: (text) => new Promise((resolve) => terminal.write(text, resolve)),
      cursor: () => ({ column: terminal.buffer.active.cursorX, row: terminal.buffer.active.cursorY }),
    });
    if (dump) {
      const buf = terminal.buffer.active;
      print(`--- ${target} (${columns}x${rows}) ---`);
      for (let i = 0; i < rows; i += 1) {
        const line = buf.getLine(i)?.translateToString(true) ?? "";
        print(`${String(i).padStart(2, "0")}| ${line}`);
      }
    }
    photograph(screenPage({ terminal, graphics, theme, title }), target, windowSize(columns, rows));
  } finally {
    await cleanup.run();
  }
}

if (isMain(import.meta.url)) {
  await runMain(async (argv) => {
    const pluginFlag = argv.find((arg) => arg.startsWith("--plugin="));
    const dump = argv.includes("--dump");
    const positional = argv.filter((arg) => !arg.startsWith("--"));
    const toolDir = toolArgument(positional);
    const pluginDir = pluginFlag ? resolve(pluginFlag.slice("--plugin=".length)) : toolDir;
    const wanted = positional.slice(1);
    const { default: scenes } = await import(pathToFileURL(join(toolDir, "docs", "screens.mjs")).href);
    mkdirSync(join(toolDir, "assets"), { recursive: true });
    for (const { name, ...scene } of scenes) {
      if (wanted.length && !wanted.includes(name)) continue;
      for (const theme of ["light", "dark"]) {
        const target = join(toolDir, "assets", `${name}.${theme}.png`);
        await shoot(pluginDir, scene, theme, target, { dump });
        print(target);
      }
    }
    return 0;
  });
}
