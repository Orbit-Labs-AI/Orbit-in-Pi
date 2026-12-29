import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import type { SessionScope } from "../host/scope.ts";
import { IDENTITY } from "../identity.ts";
import type { Level } from "../kit/command/hub.ts";
import { isRecord, writeFileAtomic } from "../kit/json.ts";
import type { VersionLog } from "../kit/lifecycle/record.ts";
import type { UninstallStep } from "../kit/lifecycle/uninstall.ts";
import { errorMessage } from "../kit/text.ts";
import { PANE_PROGRAM } from "../pane/exec.ts";

const NAME = "resume.trust.pi_viewer";
const COMMENT = `-- ${IDENTITY.product}: after a restart, Rex may start the program of the viewer's pane again. It waits for Pi there.`;
/** What was added here, by whichever installation. */
const OURS = new RegExp(`\\n?${COMMENT.replaceAll(".", "\\.")}\\nrex\\.set\\("${NAME}", .*\\n`, "g");

/** Trusts one program with one script and the ID of a session, nothing else. */
export const TRUST_RULE = `rex.set("${NAME}", { command = { "node", ${JSON.stringify(PANE_PROGRAM)}, "--resume", rex.match.uuid } })`;
const TRUSTED = JSON.stringify(["node", PANE_PROGRAM, "--resume", { match: "uuid" }]);

type Exec = SessionScope["exec"];

interface Config {
  readonly path: string;
  /** The rule, or one just like it, is in force. */
  readonly trusted: boolean;
  /** What stops Rex from reading the file, and from trusting anything. */
  readonly error: string | undefined;
}

export interface Outcome {
  readonly message: string;
  readonly level: Level;
  /** Where the rule was added. */
  readonly added?: string;
}

/** Rex exits with an error if the file has one, and its report says which. */
async function configReport(exec: Exec, what: "check" | "reload"): Promise<Record<string, unknown>> {
  const { code, killed, stderr, stdout } = await exec("rex", ["--autostart=false", "config", what, "--json"], {
    timeout: 10_000,
  });
  try {
    const value: unknown = JSON.parse(stdout);
    if (isRecord(value) && !killed && (code === 0 || errorIn(value))) return value;
  } catch {
    // Without a report there is only what Rex says of itself.
  }
  throw new Error(stderr.trim() || `rex config ${what} gave no report.`);
}

function errorIn({ diagnostics }: Record<string, unknown>): string | undefined {
  const found: unknown[] = Array.isArray(diagnostics) ? diagnostics : [];
  const error = found.find((entry) => isRecord(entry) && entry.severity === "error");
  return isRecord(error) ? `${String(error.source)}: ${String(error.message)}` : undefined;
}

/** What Rex makes of its configuration file as it is now. */
export async function rexConfig(exec: Exec): Promise<Config> {
  const report = await configReport(exec, "check");
  if (typeof report.path !== "string") throw new Error("Rex does not say where its configuration is.");
  const rules: unknown[] = Array.isArray(report.resume_rules) ? report.resume_rules : [];
  const trusted = rules.some(
    (entry) => isRecord(entry) && isRecord(entry.rule) && JSON.stringify(entry.rule.command) === TRUSTED,
  );
  return { path: report.path, trusted, error: errorIn(report) };
}

const read = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

/** The file can be a link into a folder of the user's, and keeps its rights. */
function write(path: string, text: string | undefined): void {
  if (text === undefined) rmSync(realpathSync(path));
  else writeFileAtomic(path, text, existsSync(path) ? statSync(path).mode & 0o777 : 0o644);
}

function withoutRule(path: string): void {
  const text = read(path);
  const rest = text?.replace(OURS, "");
  if (rest !== text) write(path, rest);
}

/** What Rex has against the file as it is now, if anything. */
async function objection(exec: Exec, block?: string): Promise<string | undefined> {
  try {
    const { error, trusted } = await rexConfig(exec);
    if (error || !trusted) return error ?? "the rule is not in force";
    const problem = errorIn(await configReport(exec, "reload"));
    return problem ?? (block ? await verdict(exec, block) : undefined);
  } catch (error) {
    return errorMessage(error);
  }
}

/**
 * Adds the rule at the end of Rex's configuration if the user agrees, and has Rex read it. Whatever Rex objects to, the
 * file is afterwards as it was.
 */
export async function trustPane(
  exec: Exec,
  confirm: (path: string, rule: string) => Promise<boolean>,
  block?: string,
): Promise<Outcome> {
  const { error, path, trusted } = await rexConfig(exec);
  if (error)
    return {
      message: `Rex trusts no program while ${path} has an error (${error}). Correct it, then try again. Nothing was changed.`,
      level: "warning",
    };
  const works = "After a restart Rex brings the viewer's pane back, and Pi opens the same page in it.";
  if (trusted) {
    const refused = await objection(exec, block);
    return refused
      ? { message: `Rex could not read ${path}: ${refused}`, level: "warning" }
      : { message: works, level: "info" };
  }
  if (!(await confirm(path, TRUST_RULE))) return { message: "Nothing was changed.", level: "info" };
  const old = read(path);
  const kept = old?.replace(OURS, "") ?? "";
  const gap = kept && (kept.endsWith("\n") ? "\n" : "\n\n");
  const added = `${kept}${gap}${COMMENT}\n${TRUST_RULE}\n`;
  write(path, added);
  const refused = await objection(exec, block);
  if (!refused) return { message: works, level: "info", added: path };
  // Whoever changed the file in this second keeps that.
  if (read(path) === added) write(path, old);
  else withoutRule(path);
  await configReport(exec, "reload").catch(() => undefined);
  return { message: `Rex did not take the rule: ${refused}. ${path} is as it was before.`, level: "warning" };
}

/** Why Rex would not start the program of this pane again, in its own word; undefined if it would. */
async function verdict(exec: Exec, block: string): Promise<string | undefined> {
  const args = ["--autostart=false", "block", "call", "-b", block, "program_resume_records"];
  const { records }: { records?: unknown } = JSON.parse((await exec("rex", args, { timeout: 10_000 })).stdout);
  const chosen: unknown = Array.isArray(records) ? records.find((record) => record.chosen === true) : undefined;
  if (!isRecord(chosen)) return "no_record";
  return chosen.trusted === true ? undefined : String(chosen.untrusted_reason);
}

/** What a restart of Rex would mean for the viewer: asked of Rex itself for the pane that is open. */
export async function afterRestart(exec: Exec, block: string | undefined): Promise<{ trusted: boolean; says: string }> {
  try {
    const { trusted, error } = await rexConfig(exec);
    if (error) return { trusted: false, says: error };
    const reason = trusted && block ? await verdict(exec, block) : undefined;
    if (reason) return { trusted: false, says: `Rex would not start the viewer's pane again (${reason})` };
    return {
      trusted,
      says: trusted ? "Rex brings the viewer's pane back" : "A shell keeps the viewer's place until Pi is back",
    };
  } catch (error) {
    return { trusted: false, says: errorMessage(error) };
  }
}

/** The uninstall takes out what was added here, also outside of Rex. */
export function recordRule(log: VersionLog, path: string): void {
  const record = log.read();
  if (record) log.update({ extra: { ...record.extra, rexRule: path } });
}

export function removeRule(log: VersionLog, exec: Exec): UninstallStep | undefined {
  const path = log.read()?.extra.rexRule;
  if (typeof path !== "string" || !read(path)?.match(OURS)) return undefined;
  return {
    label: `Take the viewer's rule out of ${path}`,
    run: async () => {
      withoutRule(path);
      // Without a server there is nothing to tell: it reads the file when it starts.
      await configReport(exec, "reload").catch(() => undefined);
    },
  };
}
