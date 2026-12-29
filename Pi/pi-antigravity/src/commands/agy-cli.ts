import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import type { Account } from "../accounts/account.ts";
import { explainAgyError } from "../acp/errors.ts";
import type { AgyCli } from "../agy/cli.ts";
import { agyGeminiDir } from "../agy/files.ts";
import { UsageError } from "../kit/command/hub.ts";
import { saveText } from "../state/saved-texts.ts";
import { linesOf } from "../text/lines.ts";
import type { CommandCall } from "./call.ts";
import { report } from "./report.ts";

const TIMEOUT_MS = 30_000;
const RETRY_MS = 600;
/** Longer texts of AGY's do not go into the chat, but open to be read to their end. */
const MAX_LINES = 40;

/** Flags that say what AGY may do to conversations on disk; without one it only says what it would do. */
const DISK_FLAGS = ["--yes", "-y", "--dry-run", "--undo", "--delete-backups", "--help", "-h"];

/** Runs agy for an account. A failure is tried once more, for its server is often busy; a missing sign-in is not. */
export async function runFor(account: Account, cli: AgyCli, args: readonly string[]): Promise<ExecResult> {
  const run = (): Promise<ExecResult> => cli.run(args, { env: account.environment(), timeoutMs: TIMEOUT_MS });
  const first = await run();
  if (first.code === 0 || explainAgyError(`${first.stderr} ${first.stdout}`, account.id).kind === "auth") return first;
  await sleep(RETRY_MS);
  return run();
}

export function failureOf({ stderr, stdout, code }: ExecResult, { id }: Account): string {
  return explainAgyError(stderr.trim() || stdout.trim() || `exit ${code}`, id).message;
}

async function show(call: CommandCall, label: string, args: readonly string[]): Promise<void> {
  const { account, runtime, ctx } = call;
  const result = await call.waitFor(`Asking agy: ${label}…`, runFor(account, runtime.cli, args));
  if (result.code !== 0) throw new UsageError(`${label} failed (${account.id}): ${failureOf(result, account)}`);
  const text = result.stdout.trim();
  const lines = linesOf(text);
  if (lines.length <= MAX_LINES) return call.say(text ? `${label}:\n${text}` : `${label}: (empty)`);
  if (ctx.mode === "tui") return report(call, label, [text]);
  const { path, error } = saveText(text, label);
  const more = `… ${lines.length - MAX_LINES} more lines: ${path ?? `not saved, ${error}`}`;
  call.say([`${label}:`, ...lines.slice(0, MAX_LINES), more].join("\n"));
}

const screen =
  (label: string, command: string) =>
  (call: CommandCall): Promise<void> =>
    show(call, label, ["-p", command, "--output-format", "text"]);

/** A command of agy's that lists something when nothing else is asked of it. */
const listing =
  (label: string, command: string) =>
  (call: CommandCall): Promise<void> =>
    show(call, label, [command, ...(call.words.length ? call.words : ["list"])]);

export const credits = screen("AGY Credits", "/credits");
export const hooks = screen("AGY Hooks", "/hooks");
export const permissions = screen("AGY Permissions", "/permissions");
export const mcpServers = listing("AGY MCP Servers", "mcp");
export const plugins = listing("AGY Plugins", "plugins");
export const changelog = (call: CommandCall): Promise<void> => show(call, "AGY Changelog", ["changelog"]);

const REMOTE_CONTROL = ["status", "start", "stop"];

export async function remoteControl(call: CommandCall): Promise<void> {
  const [action = "status", ...more] = call.words;
  if (!REMOTE_CONTROL.includes(action))
    throw new UsageError(`Usage: /agy remote-control [${REMOTE_CONTROL.join("|")}]`);
  await show(call, `AGY Remote Control (${action})`, ["remote-control", action, ...more]);
}

const CONVERSATION_ACTIONS = ["list", "clean", "compact"];

/** AGY's saved conversations. What would delete or rewrite them is only shown until the user adds `--yes`. */
export async function savedConversations(call: CommandCall, words = call.words): Promise<void> {
  const [action = "list", ...flags] = words;
  if (!CONVERSATION_ACTIONS.includes(action))
    throw new UsageError(`Usage: /agy conversations [${CONVERSATION_ACTIONS.join("|")}] [flags]`);
  const isPreview = action !== "list" && !flags.some((flag) => DISK_FLAGS.includes(flag));
  const args = ["conversations", action, ...flags, ...(isPreview ? ["--dry-run"] : [])];
  await show(call, `AGY Conversations (${action})`, args);
  if (isPreview) call.say(`Previewed with --dry-run. Run \`/agy conversations ${action} --yes\` to apply it.`);
}

function agentsIn(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name.startsWith(".")) return [];
      if (entry.isFile()) return entry.name.endsWith(".md") ? [entry.name.replace(/\.md$/, "")] : [];
      return existsSync(join(folder, entry.name, "agent.md")) ? [entry.name] : [];
    });
  } catch {
    return [];
  }
}

export async function agents(call: CommandCall): Promise<void> {
  const { account, runtime } = call;
  const { code, stdout } = await runFor(account, runtime.cli, ["agents"]);
  const listed = code === 0 ? stdout.trim() : "";
  const names = agentsIn(join(agyGeminiDir(), "config", "agents")).sort();
  const own = names.length
    ? `AGY User Agents (${names.length}): ${names.join(", ")}`
    : "No custom AGY agents configured.";
  call.say(listed ? `AGY Agents:\n${listed}` : own);
}
