import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readLines, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";

const PROGRAM = fileURLToPath(new URL("./agy-program.mjs", import.meta.url));

/** An update of AGY's that is one piece of its answer. */
export const says = (text, extra = {}) => ({ text, ...extra });

export const thinks = (text) => ({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });

export const callsOwnTool = (toolCallId, status, extra = {}) => ({
  sessionUpdate: "tool_call",
  toolCallId,
  status,
  name: "run_command",
  title: "make",
  rawInput: { CommandLine: "make" },
  ...extra,
});

/** News of a call; it names only what has changed. */
export const toolUpdate = (toolCallId, status, extra = {}) => ({
  sessionUpdate: "tool_call_update",
  toolCallId,
  status,
  ...extra,
});

/** An `agy` on this machine that plays a scenario; see agy-program.mjs for what one can say. */
export class MockAgy {
  /** Which scenario plays: a script of an earlier one counts as none of this one's. */
  #scene = 0;

  constructor(t, scenario = {}) {
    this.dir = tempDir(t, "agy-");
    this.binary = join(this.dir, "agy");
    this.logFile = join(this.dir, "requests.jsonl");
    this.play(scenario);
    this.install();
  }

  /** What processes started from now on do. */
  play(scenario) {
    writeFileSync(
      join(this.dir, "scenario.json"),
      JSON.stringify({ ...scenario, scene: ++this.#scene, log: this.logFile }),
    );
  }

  /** Puts the program there, as `agy update` does: in place, as another file. */
  install(note = "") {
    const script = `#!/bin/sh\n${note && `# ${note}\n`}exec '${process.execPath}' '${PROGRAM}' '${join(this.dir, "scenario.json")}' "$@"\n`;
    writeFileSync(this.binary, script);
    chmodSync(this.binary, 0o755);
  }

  /** What agy was asked, in order; with a method, only the parameters of those requests. */
  requests(method) {
    const all = readLines(this.logFile);
    return method ? all.filter((entry) => entry.method === method).map(({ params }) => params) : all;
  }

  get processes() {
    return readLines(this.logFile).filter(({ method }) => method === "spawn");
  }

  /** Waits until agy was asked something for the `count`th time. */
  asked(method, count = 1) {
    return until(
      () => this.requests(method).length >= count && this.requests(method),
      `${method} to reach agy (${count})`,
    );
  }

  /** Waits until a process of its, or every one, has ended. */
  ended(wanted) {
    const isRunning = ({ pid }) => {
      if (wanted !== undefined && pid !== wanted) return false;
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    return until(() => !this.processes.some(isRunning), "the end of agy");
  }

  /** Waits until agy has told of something this many times. */
  sent(kind, count = 1) {
    return until(
      () => this.requests("sent").filter(({ sessionUpdate }) => sessionUpdate === kind).length >= count,
      kind,
    );
  }

  /** The commands agy was run with besides `acp`. */
  get commands() {
    return this.requests("cli").map(({ command }) => command);
  }

  /** Every system prompt a conversation was opened with. */
  get systemPrompts() {
    return this.requests().flatMap(({ params }) => params._meta?.antigravity?.systemPrompt?.append ?? []);
  }

  /** The text of every prompt, its blocks joined. */
  get prompts() {
    return this.requests("session/prompt").map(({ prompt }) =>
      prompt.map((block) => block.text ?? block.resource?.text ?? `[${block.type}]`).join("\n"),
    );
  }
}
