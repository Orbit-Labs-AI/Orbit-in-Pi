#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { defaultConfigPath, validateConfig } from "../shared/core.mjs";
import {
  assertFileSnapshot,
  atomicWrite,
  canonicalPath as canonical,
  isMainModule,
  pathStat as info,
  readFileSnapshot,
  withFileLock,
} from "../shared/file-update.mjs";

const SOURCE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const MINIMUM = { pi: "1.7.0", claude: "2.1.334" };
const HELP = `Usage: ./install.sh [--agent auto|pi|claude|both] [--yes] [--dry-run]
                    [--pi-dir PATH] [--claude-dir PATH]
Installed from npm, run it as: translator install [options].

No agent: fail without writing anything. One agent: select it automatically.
Both agents: choose interactively; --yes selects both, or use --agent explicitly.
--dry-run     Show the complete plan without creating directories/files/backups.
--pi-dir      Pi config directory (default: PI_CODING_AGENT_DIR or ~/.pi/agent).
--claude-dir  Claude config directory (default: CLAUDE_CONFIG_DIR or ~/.claude).

Requires Node >=22.19, Pi >=1.7.0 / Claude Code >=2.1.334 (selected hosts only).
Installs local symlinks, never agents/dependencies; no network or credential access.
Existing settings/config/history are preserved. Conflicting paths are not replaced.
`;
const expand = (path, home, base = process.cwd()) =>
  resolve(base, path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path);

export function atLeast(version, minimum) {
  const a = version.split(".").map(Number),
    b = minimum.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}
export function parseArgs(args) {
  const options = { agent: "auto", yes: false, dryRun: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (seen.has(arg)) throw new Error(`Duplicate option: ${arg}`);
    seen.add(arg);
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--yes") options.yes = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (["--agent", "--pi-dir", "--claude-dir"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      options[{ "--agent": "agent", "--pi-dir": "piDir", "--claude-dir": "claudeDir" }[arg]] = value;
    } else throw new Error(`Unknown option: ${arg}`);
  }
  if (!["auto", "pi", "claude", "both"].includes(options.agent))
    throw new Error("--agent must be auto, pi, claude, or both");
  return options;
}

export function discoverAgents({ home = homedir(), env = process.env } = {}) {
  const result = {};
  for (const name of ["pi", "claude"]) {
    const candidates = (env.PATH || "")
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => resolve(dir, name));
    candidates.push(
      ...(name === "pi"
        ? [
            join(home, ".pi/agent/bin/pi"),
            ...(env.PI_CODING_AGENT_DIR ? [join(expand(env.PI_CODING_AGENT_DIR, home), "bin/pi")] : []),
          ]
        : [join(home, ".local/bin/claude"), join(home, ".claude/local/claude")]),
    );
    for (const binary of new Set(candidates)) {
      try {
        if (!statSync(binary).isFile()) continue;
        accessSync(binary, constants.X_OK);
      } catch {
        continue;
      }
      const probe = spawnSync(binary, ["--version"], {
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 65536,
        env,
        shell: false,
      });
      const version = probe.status === 0 && `${probe.stdout}\n${probe.stderr}`.match(/\b(\d+\.\d+\.\d+)\b/)?.[1];
      result[name] = { binary, version: version || null };
      break; // Match the executable the user's shell would actually run.
    }
  }
  return result;
}

export async function chooseAgents(found, { agent = "auto", yes = false, ask } = {}) {
  const available = ["pi", "claude"].filter((name) => found[name]);
  if (!available.length) throw new Error("Neither Pi nor Claude Code was found. Nothing was installed.");
  let selected;
  if (agent !== "auto") selected = agent === "both" ? ["pi", "claude"] : [agent];
  else if (available.length === 1) selected = available;
  else if (yes) selected = available;
  else {
    if (!ask)
      throw new Error("Both agents are installed. Use --agent pi|claude|both or --yes in non-interactive mode.");
    const answer = (await ask("Install hooks for: [1] Pi  [2] Claude Code  [3] Both  [0] Cancel: "))
      .trim()
      .toLowerCase();
    selected = {
      1: ["pi"],
      pi: ["pi"],
      2: ["claude"],
      claude: ["claude"],
      3: available,
      both: available,
      0: [],
      cancel: [],
    }[answer];
    if (!selected) throw new Error("Invalid selection. Nothing was installed.");
  }
  for (const name of selected) {
    if (!found[name]) throw new Error(`${name} is not installed. Nothing was installed.`);
    if (!found[name].version || !atLeast(found[name].version, MINIMUM[name])) {
      throw new Error(
        `${name} >=${MINIMUM[name]} is required; detected ${found[name].version || "an unrecognized version"}. Nothing was installed.`,
      );
    }
  }
  return selected;
}

function readObject(path) {
  const bytes = readFileSync(path, "utf8");
  let value;
  try {
    value = JSON.parse(bytes);
  } catch {
    throw new Error(`Invalid JSON: ${path}. Refusing to overwrite it.`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected a JSON object: ${path}`);
  return { bytes, value };
}
function writableParent(path) {
  let parent = dirname(path);
  while (!info(parent)) parent = dirname(parent);
  if (!statSync(parent).isDirectory()) throw new Error(`Parent is not a directory: ${parent}`);
  accessSync(parent, constants.W_OK);
}

export function buildPlan(
  selected,
  { sourceRoot = SOURCE_ROOT, home = homedir(), env = process.env, piDir, claudeDir } = {},
) {
  if (!selected.length || selected.some((name) => !["pi", "claude"].includes(name)))
    throw new Error("No valid agents selected");
  sourceRoot = realpathSync(sourceRoot);
  // npx runs packages from a cache that npm may clear; links into it would break.
  if (sourceRoot.split(sep).includes("_npx")) {
    throw new Error(
      "Run the installer from a permanent copy: npm install -g @orbit-labs-ai/translator, then translator install. The npx cache is temporary. Nothing was installed.",
    );
  }
  home = resolve(home);
  piDir = expand(piDir || env.PI_CODING_AGENT_DIR || join(home, ".pi/agent"), home);
  claudeDir = expand(claudeDir || env.CLAUDE_CONFIG_DIR || join(home, ".claude"), home);
  const alias = join(home, ".agents/hooks/translator");
  const operations = [],
    notes = [];
  const link = (path, target, actualTarget = target) => {
    const old = info(path);
    if (old) {
      if (
        canonical(path) === canonical(actualTarget) ||
        (old.isSymbolicLink() && resolve(dirname(path), readlinkSync(path)) === resolve(target))
      ) {
        notes.push(`Already linked: ${path}`);
        return;
      }
      throw new Error(`Conflicting path: ${path}. Refusing to overwrite it.`);
    }
    writableParent(path);
    operations.push({ type: "link", path, target });
  };
  const write = (path, content, before = null) => {
    const requestedPath = path,
      existing = info(path);
    if (existing?.isSymbolicLink()) path = realpathSync(path); // preserve dotfile symlinks
    if (existing && !statSync(path).isFile()) throw new Error(`Not a regular file: ${path}`);
    writableParent(path);
    operations.push({
      type: "write",
      path,
      requestedPath,
      targetPath: canonical(path),
      content,
      before,
      mode: existing ? statSync(path).mode & 0o777 : 0o600,
      backup: before === null ? undefined : `${path}.translator.bak.${Date.now()}.${randomUUID().slice(0, 8)}`,
    });
  };

  for (const file of [
    "shared/core.mjs",
    "shared/features.mjs",
    "shared/literals.mjs",
    "shared/recall.mjs",
    "shared/file-update.mjs",
    "control.mjs",
    "config.example.json",
    ...(selected.includes("pi") ? ["pi/index.ts"] : []),
    ...(selected.includes("claude")
      ? [
          "claude-code/bridge.mjs",
          "claude-code/records.mjs",
          "claude-code/SKILL.md",
          "claude-code/hooks/features.js",
          "claude-code/hooks/literals.js",
          "claude-code/hooks/recall.js",
          "claude-code/.claude-plugin/plugin.json",
        ]
      : []),
  ]) {
    if (!statSync(join(sourceRoot, file)).isFile()) throw new Error(`Incomplete source checkout: ${file}`);
  }
  link(alias, sourceRoot);
  link(join(home, ".local/bin/translator"), join(alias, "control.mjs"), join(sourceRoot, "control.mjs"));
  const configPath = expand(env.TRANSLATOR_CONFIG || defaultConfigPath(sourceRoot, home), home);
  if (info(configPath)) {
    const { value } = readObject(configPath);
    validateConfig(value);
    notes.push(`Keep existing translation config: ${configPath}`);
  } else {
    const { bytes, value } = readObject(join(sourceRoot, "config.example.json"));
    validateConfig(value);
    write(configPath, bytes);
  }
  if (selected.includes("pi")) {
    const settingsPath = join(piDir, "settings.json");
    const { bytes, value: settings } = info(settingsPath) ? readObject(settingsPath) : { bytes: null, value: {} };
    if (
      settings.extensions !== undefined &&
      (!Array.isArray(settings.extensions) || settings.extensions.some((p) => typeof p !== "string"))
    ) {
      throw new Error(`extensions must be a string array: ${settingsPath}`);
    }
    const ownPaths = new Set(
      [alias, sourceRoot].flatMap((base) => ["pi.ts", "pi", "pi/index.ts"].map((part) => canonical(join(base, part)))),
    );
    const extensions = (settings.extensions || []).filter(
      (entry) => !ownPaths.has(canonical(expand(entry.replace(/^[+-]/, ""), home, piDir))),
    );
    extensions.push(join(alias, "pi/index.ts"));
    if (JSON.stringify(extensions) !== JSON.stringify(settings.extensions)) {
      write(settingsPath, JSON.stringify({ ...settings, extensions }, null, 2) + "\n", bytes);
    } else notes.push(`Pi already registered: ${settingsPath}`);
  }
  if (selected.includes("claude")) {
    link(join(claudeDir, "skills/translator"), join(alias, "claude-code"), join(sourceRoot, "claude-code"));
  }
  return { selected, sourceRoot, operations, notes };
}

export function applyPlan(plan, { beforeOperation } = {}) {
  const undo = [],
    createdDirs = [];
  const ensureDir = (path) => {
    if (info(path)) {
      if (!statSync(path).isDirectory()) throw new Error(`Not a directory: ${path}`);
      return;
    }
    ensureDir(dirname(path));
    mkdirSync(path, { mode: 0o700 });
    createdDirs.push(path);
  };
  try {
    for (const op of plan.operations) {
      beforeOperation?.(op);
      ensureDir(dirname(op.path));
      if (op.type === "link") {
        symlinkSync(op.target, op.path);
        undo.push(() => {
          if (info(op.path)?.isSymbolicLink() && readlinkSync(op.path) === op.target) unlinkSync(op.path);
        });
      } else {
        const { requestedPath } = op;
        const locked = (fn) =>
          withFileLock(
            requestedPath,
            (target, assertLocked) => {
              if (target !== op.targetPath) throw new Error(`Path changed during installation: ${requestedPath}`);
              return fn(target, assertLocked);
            },
            { lockAliases: [requestedPath] },
          ); // Pi locks its logical settings path, not the symlink target.
        locked((target, assertLocked) => {
          const before = readFileSnapshot(target);
          if ((before?.bytes ?? null) !== op.before) throw new Error(`Path changed during installation: ${op.path}`);
          const mode = before?.mode ?? op.mode;
          let wrote = false,
            backupCreated = false,
            installed,
            backupState;
          // One undo owns both restoration and backup cleanup. Never delete the
          // recovery copy independently when restoring the original has failed.
          undo.push(() => {
            if (!wrote && !backupCreated) return;
            try {
              locked((target, assertLocked) => {
                const message = "Cannot roll back externally changed file";
                const check = () => {
                  assertLocked();
                  if (wrote && (!installed || installed.bytes !== op.content))
                    throw new Error(`${message}: ${op.path}`);
                  assertFileSnapshot(target, wrote ? installed : before, message);
                };
                check();
                if (wrote) {
                  if (before === null) unlinkSync(target);
                  else atomicWrite(target, before.bytes, { mode: before.mode, beforeCommit: check });
                }
              });
              if (backupCreated) {
                if (!backupState) throw new Error(`Cannot verify backup: ${op.backup}`);
                assertFileSnapshot(op.backup, backupState, "Cannot remove externally changed backup");
                unlinkSync(op.backup);
              }
            } catch (error) {
              throw new Error(
                `${error.message}${backupCreated ? `\nOriginal backup retained for recovery: ${op.backup}` : ""}`,
                { cause: error },
              );
            }
          });
          if (op.backup) {
            atomicWrite(op.backup, before.bytes, { mode: 0o600, createOnly: true });
            backupCreated = true;
            backupState = readFileSnapshot(op.backup);
          }
          atomicWrite(target, op.content, {
            mode,
            createOnly: before === null,
            beforeCommit: () => {
              assertLocked();
              assertFileSnapshot(target, before, "Path changed during installation");
            },
          });
          wrote = true;
          installed = readFileSnapshot(target);
        });
      }
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const restore of undo.reverse()) {
      try {
        restore();
      } catch (e) {
        rollbackErrors.push(e.message);
      }
    }
    for (const dir of createdDirs.reverse()) {
      try {
        rmdirSync(dir);
      } catch (e) {
        if (e.code !== "ENOTEMPTY") rollbackErrors.push(e.message);
      }
    }
    throw new Error(
      `${error.message}\n${rollbackErrors.length ? `Installation rollback incomplete. Check: ${rollbackErrors.join("; ")}` : "Installation rolled back."}`,
      { cause: error },
    );
  }
}

export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!atLeast(process.versions.node, "22.19.0"))
    throw new Error("Node.js >=22.19 is required. Nothing was installed.");
  if (process.platform === "win32")
    throw new Error("This symlink installer supports macOS/Linux. Windows is not supported.");
  const found = discoverAgents();
  for (const [name, { binary, version }] of Object.entries(found))
    console.log(`Detected ${name} ${version || "(unknown version)"}: ${binary}`);
  let rl;
  try {
    const ask =
      process.stdin.isTTY && process.stdout.isTTY
        ? async (question) => {
            rl ??= createInterface({ input: process.stdin, output: process.stdout });
            return rl.question(question);
          }
        : undefined;
    const selected = await chooseAgents(found, { ...options, ask });
    if (!selected.length) {
      console.log("Cancelled. Nothing was installed.");
      return;
    }
    const plan = buildPlan(selected, options);
    console.log(`${options.dryRun ? "Dry run" : "Install"}: ${selected.join(" + ")}`);
    for (const op of plan.operations) {
      console.log(
        op.type === "link"
          ? `  Link ${op.path} -> ${op.target}`
          : `  ${op.before === null ? "Create" : "Update"} ${op.path}`,
      );
      if (op.backup) console.log(`    Backup: ${op.backup}`);
    }
    for (const note of plan.notes) console.log(`  ${note}`);
    if (options.dryRun) {
      console.log("No changes made.");
      return;
    }
    applyPlan(plan);
    console.log("Installation complete. Keep this copy in place; the installed entries are symlinks to it.");
    if (selected.includes("pi")) console.log("Pi: run /reload or restart, then /translator status.");
    if (selected.includes("claude"))
      console.log(
        "Claude: restart, then /translator status. Native translation uses Claude's own login; Pi is not required.",
      );
    console.log("Ensure ~/.local/bin is on PATH for translator. Existing config and history were not overwritten.");
  } finally {
    rl?.close();
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
