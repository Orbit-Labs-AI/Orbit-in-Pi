import { accessSync, constants, existsSync, rmSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { notify } from "../command/hub.ts";
import type { PackageIdentity } from "../package.ts";
import { errorMessage, plainText } from "../text.ts";
import { confirmChange, reloadAndSay } from "./interaction.ts";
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
  readonly setModel?: ExtensionAPI["setModel"];
  plan(): UninstallPlan | Promise<UninstallPlan>;
  stop?(): Promise<void>;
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
  readonly #others: readonly Source[];
  readonly plan: UninstallPlan;
  readonly sources: readonly Source[];
  readonly paths: readonly string[];
  readonly #signIns: ReadonlyMap<string, unknown>;

  constructor(ctx: ExtensionCommandContext, options: UninstallOptions, plan: UninstallPlan, others: readonly Source[]) {
    this.#ctx = ctx;
    this.#options = options;
    this.#others = others;
    this.plan = plan;
    this.sources = options.registrations.sources;
    this.paths = removalTargets(plan.paths);
    this.#signIns = storedSignIns(options.agentDir, plan.signIns);
  }

  get signIns(): string[] {
    return [...this.#signIns.keys()];
  }

  async run(): Promise<void> {
    const { plan } = this;
    const { registrations } = this.#options;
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
        await this.#refresh();
        await registrations.unregister();
      },
    );
    plan.freeze?.();
    await this.#deletePackages();
    if ((this.paths.length || plan.steps?.length) && !(await this.#stillAbsent())) return;
    for (const path of this.paths)
      await this.#attempt(`Could not delete ${path}`, () =>
        rmSync(path, { recursive: true, force: true, maxRetries: 2 }),
      );
    for (const { label, run } of plan.steps ?? []) await this.#attempt(label, run);
    if (plan.providerPrefixes?.length) {
      if (!(await this.#stillAbsent())) return;
      await this.#forgetModels(plan.providerPrefixes);
    }
    if (this.#signIns.size && (await this.#stillAbsent()))
      await this.#attempt("Could not sign out", () => this.#signOut());
  }

  /** A copy that is registered meanwhile would run without what is deleted here. */
  async #refresh(): Promise<void> {
    const { registrations, identity } = this.#options;
    await registrations.refresh();
    if (!isDeepStrictEqual(await registrations.others(identity), this.#others))
      throw new Error("Package registrations changed; retry the command.");
  }

  async #stillAbsent(): Promise<boolean> {
    try {
      await this.#refresh();
      return true;
    } catch (error) {
      this.problems.push(`Cleanup stopped: ${errorMessage(error)}`);
      return false;
    }
  }

  async #check(): Promise<void> {
    const { agentDir } = this.#options;
    await this.#require("settings.json cannot be updated", "nothing was changed", () => this.#refresh());
    const files = [
      ...(this.sources.length || this.plan.providerPrefixes?.length ? [join(agentDir, "settings.json")] : []),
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

  async #deletePackages(): Promise<void> {
    for (const source of this.sources) {
      await this.#options.registrations.deleteFiles(source).catch((error: unknown) => {
        this.notes.push(
          `The files of ${source.source} could not be deleted (${errorMessage(error)}); Pi no longer loads them.`,
        );
      });
    }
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
    const { failed, manual } = await signOut(this.#options.agentDir, this.#signIns);
    this.problems.push(...failed.map((id) => `Could not sign out ${id}; run pi auth logout ${id}.`));
    if (manual.length) this.notes.push(`Still signed in: ${manual.join(", ")}. Use /logout to sign out.`);
  }
}

/** Stopping a package in the middle of a turn would take away what the turn uses. */
function busy(ctx: ExtensionCommandContext, product: string): boolean {
  if (ctx.isIdle()) return false;
  notify(ctx, `Wait until Pi is idle, then run the uninstall of ${product} again.`, "warning");
  return true;
}

/** While Pi loads the plugin from elsewhere too, all but the registration belongs to that copy and stays. */
export async function uninstallPackage(ctx: ExtensionCommandContext, options: UninstallOptions): Promise<void> {
  const { registrations, identity, stop } = options;
  const { product } = identity;
  if (busy(ctx, product)) return;
  const others = await registrations.others(identity);
  const elsewhere = `${product} also runs from ${others.map(({ source }) => source).join(" and ")}`;
  if (others.length && !registrations.sources.length) {
    const stays = `Nothing was removed: ${elsewhere}, with the same data. Stop passing this copy with -e to unload it.`;
    notify(ctx, stays, "warning");
    return;
  }
  const plan = others.length
    ? {
        paths: [],
        notes: [`${elsewhere}. Its settings and data stay for that copy; to delete them too, uninstall it afterwards.`],
        ...(stop ? { stop } : {}),
      }
    : await options.plan();
  const uninstall = new Uninstall(ctx, options, plan, others);
  const bundled = registrations.bundleEntry ? product : undefined;
  const summary = uninstallSummary(uninstall.sources, uninstall.paths, uninstall.signIns, plan, bundled);
  const removed = others.length ? `This copy of ${product}` : product;
  const after = others.length ? "with the other copy" : bundled ? "without this plugin" : "without the package";
  const approved = await confirmChange(
    ctx,
    others.length ? `Remove this copy of ${product}?` : `Uninstall ${product}?`,
    plainText(
      [
        summary,
        typeof ctx.reload === "function"
          ? `Pi reloads ${after} afterwards.${bundled ? " Other bundled plugins stay installed." : ""}`
          : "Restart Pi afterwards to unload it.",
      ].join("\n\n"),
    ),
  );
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
  const said = (what: string): string => [what, ...notes].join("\n");
  if (!sources.length)
    return notify(ctx, said(`${product} data was removed. Stop passing it with -e to unload it.`), "info");
  // Started by a command line flag instead of a command, the context cannot reload.
  if (typeof ctx.reload !== "function")
    return notify(ctx, said(`${removed} was removed. Restart Pi to unload it.`), "info");
  await ctx.waitForIdle();
  await reloadAndSay(ctx, said(`${removed} was removed.`), "Run /reload to unload it.");
}
