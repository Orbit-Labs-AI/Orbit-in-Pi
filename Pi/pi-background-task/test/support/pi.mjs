import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { cleanUp } from "../../../../scripts/pi/testkit/cleanup.mjs";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { pidOf } from "../../src/protocol.mjs";

export const PLUGIN = fileURLToPath(new URL("../..", import.meta.url));
export const e2e = { skip: !TERMINAL_PLATFORM && "terminal checks need macOS or Linux", timeout: 60_000 };

/** An agent that runs the script a prompt names and repeats what came back, as agents reach the task tools today. */
const agent =
  (scripts) =>
  ({ messages }) => {
    const last = messages.at(-1);
    const text = textOf(last).trim();
    if (last.role === "user" && scripts[text]) return { tool: "codemode", args: { code: scripts[text] } };
    return last.role === "tool" ? `The script said: ${text.split("Output:").at(-1).trim()}` : `Heard: ${text}`;
  };

/** The real Pi with this plugin, codemode and tmux sockets of its own. */
export async function piWithTasks(t, { scripts = {}, env = {}, settings = {}, ...options } = {}) {
  // Short: a socket's path has room for about 104 bytes.
  const sockets = mkdtempSync("/tmp/pibg-");
  cleanUp(t, () => rmSync(sockets, { recursive: true, force: true }));
  const pi = await PiSandbox.create(t, {
    tools: [PLUGIN],
    extensions: ["builtin:codemode"],
    settings: { defaultTools: ["+codemode"], ...settings },
    respond: agent(scripts),
    env: { TMUX_TMPDIR: sockets, ...env },
    ...options,
  });
  const store = join(pi.project, ".pi", "background-tasks", "instances");
  return {
    pi,
    /** The records of every task in the project: what it runs, how it ended, and the pid of its Pi. */
    tasks: () =>
      readdirSync(store).flatMap((instance) =>
        readdirSync(join(store, instance)).map((id) => {
          const result = join(store, instance, id, "result.json");
          const meta = readJson(join(store, instance, id, "meta.json"));
          return { ...meta, result: existsSync(result) ? readJson(result) : undefined, owner: pidOf(instance) };
        }),
      ),
    /** The tmux servers of this plugin that are there, or whose socket was left. */
    servers: () => readdirSync(join(sockets, `tmux-${process.getuid()}`)).filter((name) => name.startsWith("pi-bg-")),
  };
}

/** The agent has said what its script returned, and its run is over: Pi refuses a /reload before that. */
export const answered = (ui) =>
  ui.see((view) => view.includes("The script said") && !view.includes("Working"), "the end of the run");

/** Pi as another program runs it: a command on each line in, an event on each line out. */
export function rpcMode(t, pi, options) {
  const args = pi.arguments({ ...options, args: ["--mode", "rpc"] });
  const child = spawn(process.execPath, args, { cwd: pi.project, env: pi.env, stdio: ["pipe", "pipe", "inherit"] });
  cleanUp(t, () => child.kill("SIGKILL"));
  const lines = createInterface({ input: child.stdout });
  return {
    /** Sends a command and waits for the next event of a type. */
    event: (type, command) =>
      new Promise((resolve) => {
        const look = (line) => {
          const event = JSON.parse(line);
          if (event.type !== type) return;
          lines.off("line", look);
          resolve(event);
        };
        lines.on("line", look);
        child.stdin.write(`${JSON.stringify(command)}\n`);
      }),
    async quit() {
      child.stdin.end();
      await once(child, "exit");
    },
  };
}
