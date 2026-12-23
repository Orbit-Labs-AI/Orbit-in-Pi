import { accessSync, constants, existsSync, rmSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { notify } from "../command/hub.ts";
import type { PackageIdentity } from "../package.ts";
import { errorMessage, plainText } from "../text.ts";
import { forgetModels, leaveRemovedModel, ProviderModels } from "./model-references.ts";
import type { Registrations } from "./registrations.ts";
import { signOut, storedSignIns } from "./sign-ins.ts";
import type { Source } from "./sources.ts";

export interface UninstallStep {
  readonly label: string;
  run(): void | Promise<void>;
}

export interface UninstallPlan {
  readonly paths: readonly string[];
  /** Prefixes of the models it registers, such as `antigravity-1/`. */
  readonly providerPrefixes?: readonly string[];
  /** Entries of auth.json nothing else can use, such as its own accounts. */
  readonly signIns?: readonly string[];
  /** What the question adds, such as what stays. */
  readonly notes?: readonly string[];
  readonly steps?: readonly UninstallStep[];
  stop?(): Promise<void>;
  /** From here on nothing may write into the data folder. */
  freeze?(): void;
}

interface UninstallOptions {
  readonly agentDir: string;
  readonly identity: PackageIdentity;
  readonly registrations: Registrations;
  readonly plan: UninstallPlan;
  readonly setModel?: ExtensionAPI["setModel"];
}

export function removalTargets(paths: readonly string[]): string[] {
  const existing = paths.filter((path) => existsSync(path));
  return existing.filter((path) => !existing.some((other) => path.startsWith(`${other}${sep}`)));
}

export function uninstallSummary(
  sources: readonly Source[],
  paths: readonly string[],
  signIns: readonly string[],
  plan: UninstallPlan,
  bundledPlugin?: string,
): string {
  const prefixes = plan.providerPrefixes?.map((prefix) => `${prefix}*`).join(", ");
  const steps = [
    ...sources.map(
      ({ source, scope }) =>
        `${bundledPlugin ? "Disable " + bundledPlugin + " in" : "Unregister"} ${source}${scope === "project" ? " (project)" : ""}`,
    ),
    ...paths.map((path) => `Delete ${path}`),
    ...(plan.steps ?? []).map(({ label }) => label),
    ...(prefixes
      ? [`Remove ${prefixes} models from enabledModels and move a default model among them to another scoped model`]
      : []),
    ...(signIns.length ? [`Sign out ${signIns.join(", ")} (their entries in auth.json)`] : []),
  ];
  return [
    steps.join("\n") || "Nothing is registered or stored.",
    ...(plan.notes?.length ? [plan.notes.join("\n")] : []),
  ].join("\n\n");
}

/** Pi reads a read-only settings.json without an error and fails only when it writes, after npm removed the package. */
function unwritable(files: readonly string[]): string[] {
  const writable = (path: string): boolean => {
    try {
      accessSync(path, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };
  return files.filter((file) => {
    if (existsSync(file)) return !writable(file) || !writable(dirname(file));
    let folder = dirname(file);
    while (!existsSync(folder) && dirname(folder) !== folder) folder = dirname(folder);
    return !writable(folder);
  });
}

/** Something that has to be true before the package loses anything. */
class Refusal extends Error {}

/**
 * One uninstall. The order keeps a failure from leaving half a package: processes stop first, or nothing changes; then
 * Pi unregisters it, or its data stays; only then files, models and sign-ins go.
 */
class Uninstall {
  readonly problems: string[] = [];
  readonly notes: string[] = [];
  readonly #ctx: ExtensionCommandContext;
  readonly #options: UninstallOptions;
  readonly sources: readonly Source[];
  readonly paths: readonly string[];
  readonly signIns: readonly string[];

  constructor(ctx: ExtensionCommandContext, options: UninstallOptions) {
    this.#ctx = ctx;
    this.#options = options;
    this.sources = options.registrations.sources;
    this.paths = removalTargets(options.plan.paths);
    this.signIns = storedSignIns(options.agentDir, options.plan.signIns);
  }

  async run(): Promise<void> {
    const { plan, registrations } = this.#options;
    await this.#check();
    await this.#require(
      "Background processes could not be stopped",
      "nothing was changed. Restart Pi and run the uninstall again",
      async () => plan.stop?.(),
    );
    await this.#require(
      "Could not unregister the package",
      "its data was kept. Its processes are stopped: run /reload to start it again",
      async () => {
        await registrations.refresh();
        await registrations.unregister();
      },
    );
    plan.freeze?.();
    await this.#deleteFiles();
    for (const { label, run } of plan.steps ?? []) await this.#attempt(label, run);
    if (plan.providerPrefixes?.length) {
      if (!(await this.#stillAbsent())) return;
      await this.#forgetModels(plan.providerPrefixes);
    }
    if (this.signIns.length && (await this.#stillAbsent())) await this.#signOut();
  }

  async #stillAbsent(): Promise<boolean> {
    try {
      await this.#options.registrations.refresh();
      return true;
    } catch (error) {
      this.problems.push(`Cleanup stopped: ${errorMessage(error)}`);
      return false;
    }
  }

  async #check(): Promise<void> {
    const { agentDir, plan, registrations } = this.#options;
    await this.#require("settings.json cannot be updated", "nothing was changed", () => registrations.refresh());
    const files = [
      ...(this.sources.length || plan.providerPrefixes?.length ? [join(agentDir, "settings.json")] : []),
      ...(this.sources.some(({ scope }) => scope === "project") ? [join(this.#ctx.cwd, ".pi", "settings.json")] : []),
    ];
    const blocked = unwritable(files);
    if (blocked.length) throw new Refusal(`${blocked.join(" and ")} cannot be written; nothing was changed.`);
  }

  async #require(failure: string, consequence: string, task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      throw new Refusal(`${failure} (${errorMessage(error)}); ${consequence}.`);
    }
  }

  async #attempt(label: string, task: () => void | Promise<void>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.problems.push(`${label}: ${errorMessage(error, "failed")}.`);
    }
  }

  async #deleteFiles(): Promise<void> {
    for (const source of this.sources) {
      await this.#options.registrations.deleteFiles(source).catch((error: unknown) => {
        this.notes.push(
          `The files of ${source.source} could not be deleted (${errorMessage(error)}); Pi no longer loads them.`,
        );
      });
    }
    for (const path of this.paths)
      await this.#attempt(`Could not delete ${path}`, () =>
        rmSync(path, { recursive: true, force: true, maxRetries: 2 }),
      );
  }

  async #forgetModels(prefixes: readonly string[]): Promise<void> {
    const { registrations, setModel } = this.#options;
    const removed = new ProviderModels(prefixes);
    await this.#attempt("Could not remove model settings", async () => {
      const { problems, notes } = await forgetModels(this.#ctx, registrations.settings, removed);
      this.problems.push(...problems);
      this.notes.push(...notes);
      const moved = await leaveRemovedModel(this.#ctx, registrations.settings, removed, setModel);
      if (moved) this.notes.push(moved);
    });
  }

  async #signOut(): Promise<void> {
    const { failed, manual } = await signOut(this.#options.agentDir, this.signIns);
    this.problems.push(...failed.map((id) => `Could not sign out ${id}; run pi auth logout ${id}.`));
    if (manual.length) this.notes.push(`${manual.join(", ")} stay signed in: remove them with /logout.`);
  }
}

/** Stopping a package in the middle of a turn would take away what the turn uses. */
function busy(ctx: ExtensionCommandContext, product: string): boolean {
  if (ctx.isIdle()) return false;
  notify(ctx, `Wait until Pi is idle, then run the uninstall of ${product} again.`, "warning");
  return true;
}

/** Removes the registration, every file, the models and the sign-ins of a package, then reloads Pi without it. */
export async function uninstallPackage(ctx: ExtensionCommandContext, options: UninstallOptions): Promise<void> {
  const { product } = options.identity;
  if (busy(ctx, product)) return;
  const uninstall = new Uninstall(ctx, options);
  const bundled = options.registrations.bundleEntry ? product : undefined;
  const summary = uninstallSummary(uninstall.sources, uninstall.paths, uninstall.signIns, options.plan, bundled);
  const after =
    typeof ctx.reload === "function"
      ? bundled
        ? "Pi reloads without this plugin. Other bundled plugins stay installed."
        : "Pi reloads without the package afterwards."
      : "Restart Pi afterwards to unload it.";
  const approved = await ctx.ui.confirm(`Uninstall ${product}?`, plainText(`${summary}\n\n${after}`));
  if (!approved || busy(ctx, product)) return;
  try {
    await uninstall.run();
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    notify(ctx, `${product} is still installed:\n${error.message}`, "error");
    return;
  }
  const { problems, notes, sources } = uninstall;
  if (problems.length) {
    notify(
      ctx,
      `${product} was partly removed:\n${[...problems, ...notes].join("\n")}\nRun /reload to unload what is left of it.`,
      "warning",
    );
    return;
  }
  const said = (what: string): void => notify(ctx, [what, ...notes].join("\n"), "info");
  if (!sources.length) return said(`${product} data was removed. Stop passing it with -e to unload it.`);
  // Started by a command line flag instead of a command, the context cannot reload.
  if (typeof ctx.reload !== "function") return said(`${product} was removed. Restart Pi to unload it.`);
  // Pi's reload clears the chat, and with it what the user still has to read.
  if (notes.length) return said(`${product} was removed. Run /reload to unload it.`);
  said(`${product} was removed. Reloading…`);
  await ctx.waitForIdle();
  await ctx.reload();
}
