import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { host } from "../host.mjs";
import { readJson, readLines, tempDir, writeFiles } from "./files.mjs";
import { LoopbackModel } from "./model.mjs";
import { packedTool } from "./packed.mjs";
import { Terminal } from "./terminal.mjs";

/** Nothing that asks, phones home or starts by itself. */
const SETTINGS = {
  theme: "dark",
  quietStartup: true,
  radiusIntroShown: true,
  enableInstallTelemetry: false,
  enableAnalytics: false,
  defaultProjectTrust: "never",
  cacheWarming: "off",
  retry: { enabled: false },
  compaction: { enabled: false },
};
const BARE = ["--offline", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates"];

function sandboxEnvironment(root, env = {}) {
  for (const name of ["home", "agent", "project", "bin", "tmp", "mcp"]) mkdirSync(join(root, name));
  return {
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    SHELL: "/bin/sh",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    LANG: "en_US.UTF-8",
    PI_CODING_AGENT_DIR: join(root, "agent"),
    PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"),
    MCP_POOL_HOME: join(root, "mcp"),
    PI_OFFLINE: "1",
    ...env,
    NODE_OPTIONS: `--import=${new URL("./guard.mjs", import.meta.url).href}`,
  };
}

/** The command line program Pi ships, not the SDK's unbundled one. */
export function piProgram() {
  const root = dirname(dirname(realpathSync(host().sdkEntry)));
  const { bin } = readJson(join(root, "package.json"));
  return resolve(root, typeof bin === "string" ? bin : bin.pi);
}

/**
 * The real Pi on its own: home, agent folder and project are thrown away, the model runs on this machine, and none of
 * the user's variables, sign-ins, extensions or sessions reach it.
 */
export class PiSandbox {
  root;
  home;
  agentDir;
  project;
  bin;
  env;
  model;
  #extensions = [];

  /**
   * `tools` are tool folders, loaded as npm installs them; `extensions` further files, and `first` those that Pi loads
   * before the tools, which is also the order it stops them in. `respond` is what the model
   * says (see LoopbackModel), `files` go into the agent folder, `programs` are scripts put first on PATH.
   */
  static async create(
    t,
    {
      first = [],
      tools = [],
      extensions = [],
      respond,
      model,
      settings = {},
      files = {},
      programs = {},
      env = {},
    } = {},
  ) {
    const pi = new PiSandbox();
    pi.root = tempDir(t, "orbit-pi-");
    pi.env = sandboxEnvironment(pi.root, env);
    [pi.home, pi.agentDir, pi.project, pi.bin] = ["home", "agent", "project", "bin"].map((name) => join(pi.root, name));
    pi.model = await LoopbackModel.start(t, respond, model);
    writeFiles(pi.agentDir, {
      "settings.json": { ...SETTINGS, ...settings },
      "models.json": { providers: { [LoopbackModel.PROVIDER]: pi.model.provider } },
      ...files,
    });
    for (const [name, script] of Object.entries(programs)) pi.program(name, script);
    pi.#extensions = [...first, ...tools.map((tool) => join(packedTool(tool), "index.ts")), ...extensions];
    return pi;
  }

  /** Puts a program first on Pi's PATH; the script needs its own `#!` line. */
  program(name, script) {
    writeFileSync(join(this.bin, name), script);
    chmodSync(join(this.bin, name), 0o755);
  }

  get settings() {
    return readJson(join(this.agentDir, "settings.json"));
  }

  sessionFile(name) {
    return join(this.root, `${name}.jsonl`);
  }

  /** The records Pi wrote to a session. */
  session(name) {
    return readLines(this.sessionFile(name));
  }

  /** What is left in the temporary folder Pi used. */
  get leftovers() {
    return join(this.root, "tmp");
  }

  arguments({ session, args = [], installed = false } = {}) {
    return [
      piProgram(),
      ...BARE,
      "--provider",
      LoopbackModel.PROVIDER,
      "--model",
      LoopbackModel.ID,
      ...(installed ? [] : ["--no-extensions", ...this.#extensions.flatMap((file) => ["-e", file])]),
      ...(session ? ["--session", this.sessionFile(session)] : []),
      ...args,
    ];
  }

  /** Pi in its terminal interface. */
  terminal(t, { mode = "fullscreen", columns, rows, ...options } = {}) {
    const command = [process.execPath, ...this.arguments(options), "--tui-mode", mode];
    return Terminal.start(t, { command, env: this.env, cwd: this.project, columns, rows });
  }

  /** One run without an interface, such as `["-p", "Hello"]` or `["--mode", "json", "Hello"]`. */
  run(args, options = {}) {
    return this.cli([...this.arguments(options).slice(1), ...args]);
  }

  /** The pi command with exactly these arguments, such as `["install", folder]`. */
  cli(args) {
    const options = { cwd: this.project, env: this.env, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 };
    const running = promisify(execFile)(process.execPath, [piProgram(), ...args], options);
    running.child.stdin.end();
    return running;
  }
}

export const readText = (path) => readFileSync(path, "utf8");
