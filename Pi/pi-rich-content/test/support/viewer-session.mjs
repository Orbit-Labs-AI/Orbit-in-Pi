import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readJson, readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { graphics, piInRex, REX } from "./pi.mjs";

export const TOGGLE = process.platform === "darwin" ? "\x1b[118;6u" : "\x1b[118;7u";
/** The same key as it is let go, which terminals with the Kitty protocol report as well. */
export const letGo = (key) => (key.length > 1 ? key.replace("u", ":3u") : `\x1b[${key.codePointAt(0)};1:3u`);
const PICTURE = "\u{10eeee}";
export const DEAD = (terminal) => terminal.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_dead}").trim() === "1";
export const pidOf = (terminal) => Number(terminal.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_pid}"));

const answer = ({ messages }) =>
  messages.at(-1).role === "tool"
    ? "Look at the page."
    : {
        tool: "artifact",
        args: { title: "Plans", html: '<body style="height:4000px" onclick="scrollBy(0,1200)"><h1>Plans page</h1>' },
      };

/** Run Pi and the actual pane program in a Rex that can stop and come back. */
export async function viewerSession(
  t,
  { mode = "fullscreen", columns = 180, respond = answer, open = "side", viewer = {}, first, before } = {},
) {
  const { pi, rex } = await piInRex(t, {
    first,
    env: { ...graphics, TERM_PROGRAM: "rex" },
    respond,
    files: { "pi-rich-content/config.json": { schema: 4, artifacts: { libraries: false, open }, viewer } },
  });
  before?.({ pi });
  const change = (state) => writeFileSync(pi.env.FAKE_REX_STATE, JSON.stringify(state));
  const f = {
    pi,
    rex,
    start: (options) => pi.terminal(t, { mode, columns, session: "work", args: ["--no-builtin-tools"], ...options }),
    get state() {
      return join(pi.agentDir, "pi-rich-content", "viewer", `${pi.session("work")[0].id}.json`);
    },
    calls: () => readLines(pi.env.FAKE_REX_LOG).length,
    saved: () => (existsSync(f.state) ? readJson(f.state) : undefined),
    /** What Rex runs in the newest pane, in a terminal of its own. */
    async pane(title = "Plans") {
      const { command, cwd, env } = Object.values(rex().state.programs).at(-1);
      const pane = Terminal.start(t, { command, env: { ...pi.env, ...env }, cwd, columns: 90, rows: 36 });
      const shown = (view) =>
        view.split("\n")[0].includes(title) &&
        view.includes("Close") &&
        (title.endsWith(".png") || view.includes(PICTURE));
      await pane.see(shown, `the page ${title}`, 9000);
      assert.equal(existsSync(dirname(command.at(-2))), false, "nothing else can attach after the handshake");
      return pane;
    },
    /** A click advances the test page by 1,200 pixels. On reopening the next click must start where we left off. */
    async advance(pane, times) {
      pane.click(20, 10);
      await until(
        () => Math.abs((f.saved()?.spot?.[0]?.top ?? 0) * 4000 - 1200 * times) < 20,
        () => "page after " + times + " click(s): " + JSON.stringify(f.saved()?.spot),
      );
    },
    /** The user moves the pane. */
    place(side, share) {
      const [block] = rex().panes;
      const [chat, viewer] = [{ block_id: FakeRex.PI }, { block_id: block }];
      const first = side === "left";
      const [before, after] = first ? [viewer, chat] : [chat, viewer];
      const split = {
        split_id: "split:user",
        direction: "horizontal",
        ratio: first ? share : 1 - share,
        before,
        after,
      };
      change({ ...rex().state, layout: { split } });
    },
    /** What the program of a pane leaves to Rex, which closes the pane then. */
    drop(block) {
      const next = rex();
      next.drop(block);
      change(next.state);
    },
    /** Rex stops: its panes hang up and nothing answers any more. Then it is back, with `runs` in the viewer's pane. */
    async restart(terminals, runs) {
      const [block] = rex().panes;
      pi.program("rex", "#!/bin/sh\necho 'no Rex server is running' >&2\nexit 4\n");
      await Promise.all(terminals.map((terminal) => terminal.close()));
      pi.program("rex", `#!/bin/sh\nexec '${process.execPath}' '${REX}' "$@"\n`);
      const left = await runs?.(block);
      const next = rex();
      next.restart({ [block]: left });
      change(next.state);
      return block;
    },
    /** What Rex starts again in the pane if the user trusts it. */
    async waiting(block) {
      const { command, cwd, env } = rex().state.programs[block];
      const resumed = [command[0], command[1], "--resume", command.at(-1)];
      f.left = Terminal.start(t, {
        command: resumed,
        env: { ...pi.env, ...env, REX_BLOCK: block, OSC7577_TOKEN: "dummy-token-replace-me" },
        cwd,
        columns: 90,
        rows: 36,
      });
      await f.left.see(/Plans\n Waiting for Pi/);
      return { foreground: { pid: pidOf(f.left), name: "node", script: command[1] }, ancestors: [{ name: "zsh" }] };
    },
    async shell() {
      f.left = Terminal.start(t, { command: ["/bin/sh"], env: pi.env, cwd: pi.project });
      return { foreground: { pid: pidOf(f.left), name: "sh" }, ancestors: [] };
    },
  };
  f.ui = f.start();
  await f.ui.see("Fixture ready");
  assert.equal(existsSync(pi.env.FAKE_REX_STATE), false, "no Rex command until there is an item to open");
  return f;
}

export async function withPage(t, options = {}) {
  const f = await viewerSession(t, options);
  f.ui.send("Compare.");
  if (options.viewer?.place !== "dock") {
    await until(() => f.rex().panes.length, "Pi opens the viewer", { timeoutMs: 9000 });
    f.viewer = await f.pane(options.title);
  }
  await f.ui.see("Look at the page.", "the answer", 9000);
  return f;
}
