import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { host } from "../host.mjs";
import { cleanUp } from "./cleanup.mjs";

const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const PANE = "pi:0.0";
/** What a crash of Pi or an extension leaves on the screen. */
const CRASH = /TypeError:|ReferenceError:|Unhandled|Extension error|Failed to load extension|ctx is stale/;
/** The marks that say which part of a picture a cell shows would fill the output of a failed test. */
const PICTURE_CELL = /(\u{10eeee})\p{M}*/gu;

/** It ended with its program, or never began. */
const NO_SERVER = /no server running|error connecting to/;

/** Whether a program was there to get a signal; 0 only asks. */
function signal(pid, name = 0) {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false;
  }
}

export const TERMINAL_PLATFORM = ["darwin", "linux"].includes(process.platform);

/** A program in a terminal of its own: a private tmux server, so nothing of the user's terminal is touched. */
export class Terminal {
  #socket = `orbit-${process.pid}-${randomUUID().slice(0, 8)}`;
  #options;
  #program;

  constructor(options) {
    this.#options = options;
  }

  static start(t, { command, env, cwd, columns = 100, rows = 48 }) {
    assert.equal(spawnSync("tmux", ["-V"], { stdio: "ignore" }).status, 0, "end-to-end tests need tmux");
    const terminal = new Terminal({ env, cwd });
    const variables = Object.entries(env).map(([name, value]) => quote(`${name}=${value}`));
    const launch = ["exec", "/usr/bin/env", "-i", ...variables, ...command.map(quote)].join(" ");
    cleanUp(t, () => terminal.close());
    terminal.tmux("new-session", "-d", "-s", "pi", "-x", String(columns), "-y", String(rows), launch);
    terminal.#program = Number(terminal.#state("pane_pid"));
    terminal.tmux("set-option", "-g", "status", "off");
    terminal.tmux("set-option", "-g", "remain-on-exit", "on");
    return terminal;
  }

  tmux(...args) {
    const { env, cwd } = this.#options;
    const options = { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 };
    return execFileSync("tmux", ["-L", this.#socket, "-f", "/dev/null", ...args], options);
  }

  /** The screen with up to 200 lines above it. */
  get screen() {
    const text = this.tmux("capture-pane", "-p", "-J", "-S", "-200", "-t", PANE).replace(PICTURE_CELL, "$1");
    return text
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n");
  }

  /** The visible rows alone, as a click counts them. */
  get rows() {
    return this.tmux("capture-pane", "-p", "-t", PANE).split("\n");
  }

  /** The screen with its escape sequences, hyperlinks included. */
  get ansi() {
    return this.tmux("capture-pane", "-p", "-e", "-t", PANE);
  }

  /** Waits until the screen passes a check: a function, a pattern or a text. */
  async see(check, what = String(check), timeoutMs = 20_000) {
    const passes =
      typeof check === "function"
        ? check
        : (view) => (check instanceof RegExp ? check.test(view) : view.includes(check));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const view = this.screen;
      assert.doesNotMatch(view, CRASH);
      if (await passes(view)) return view;
      if (Date.now() > deadline) assert.fail(`Not seen: ${what}\n${view}`);
      await delay(50);
    }
  }

  type(text) {
    this.tmux("send-keys", "-t", PANE, "-l", "--", text);
  }

  key(...names) {
    this.tmux("send-keys", "-t", PANE, ...names);
  }

  /** Types a line and presses Enter. */
  send(line) {
    this.type(line);
    this.key("Enter");
  }

  /** A left click on a cell, counted from the top left. `modifiers` are the bits of the mouse protocol: 4 Shift, 8 Alt, 16 Ctrl. */
  click(column, row, modifiers = 0) {
    for (const end of ["M", "m"]) this.type(`\x1b[<${modifiers};${column + 1};${row + 1}${end}`);
  }

  /** Clicks the first place on the screen that shows a text. */
  clickOn(text, modifiers) {
    const rows = this.rows;
    const row = rows.findIndex((line) => line.includes(text));
    assert.ok(row >= 0, `${text} is on the screen\n${rows.join("\n")}`);
    const { visibleWidth } = createRequire(host().sdkEntry)("@earendil-works/pi-tui");
    this.click(visibleWidth(rows[row].slice(0, rows[row].indexOf(text))), row, modifiers);
  }

  resize(columns, rows) {
    this.tmux("resize-window", "-t", "pi:0", "-x", String(columns), "-y", String(rows));
  }

  /** Ctrl+D, and a clean exit. */
  async exit(timeoutMs = 10_000) {
    this.key("C-d");
    const deadline = Date.now() + timeoutMs;
    while (this.#state("pane_dead") !== "1") {
      if (Date.now() > deadline) assert.fail(`Pi did not exit\n${this.screen}`);
      await delay(50);
    }
    assert.equal(this.#state("pane_dead_status"), "0", `Pi failed at its exit\n${this.screen}`);
  }

  /** Ends the program with its terminal and waits until it is gone: it may still write into a folder that goes next. */
  async close() {
    try {
      this.tmux("kill-server");
    } catch (error) {
      if (!NO_SERVER.test(error.stderr ?? "")) throw error;
    }
    const patience = Date.now() + 3000;
    while (this.#program && signal(this.#program, Date.now() > patience ? "SIGKILL" : 0)) await delay(20);
    // tmux itself leaves the file of a private socket behind.
    const { TMUX_TMPDIR = "/tmp" } = this.#options.env;
    rmSync(join(TMUX_TMPDIR, `tmux-${process.getuid()}`, this.#socket), { force: true });
  }

  #state(name) {
    return this.tmux("display-message", "-p", "-t", PANE, `#{${name}}`).trim();
  }
}
