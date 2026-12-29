import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Subcommand } from "../command/hub.ts";
import { lazy } from "../lazy.ts";
import { installationOf, slash, type PackageIdentity } from "../package.ts";
import { processState } from "../process-state.ts";
import { NpmPackage } from "./npm.ts";
import { DAY_MS, VersionLog } from "./record.ts";
import type { UninstallPlan } from "./uninstall.ts";
import { compareVersions } from "./versions.ts";

const updateModule = lazy(() => import("./update.ts"));
const uninstallModule = lazy(() => import("./uninstall.ts"));
const sourcesModule = lazy(() => import("./registrations.ts"));

/** When this Pi asked npm about a package: the plugins of Orbit in Pi share one, and one answer does for all. */
const asked = processState(
  "orbit.lifecycle.update-checks.v1",
  () => new Map<string, number>(),
  (value): value is Map<string, number> => value instanceof Map,
);

type LifecycleHost = Pick<ExtensionAPI, "exec" | "getSettings" | "setModel">;

export class PackageLifecycle {
  readonly identity: PackageIdentity;
  readonly agentDir: string;
  readonly log: VersionLog;
  /** What an update replaces: the plugin's own package, or Orbit in Pi around it. */
  readonly installation: PackageIdentity;
  readonly #pi: LifecycleHost;
  #checking?: Promise<string | undefined>;

  constructor(pi: LifecycleHost, agentDir: string, identity: PackageIdentity) {
    this.#pi = pi;
    this.agentDir = agentDir;
    this.identity = identity;
    this.log = new VersionLog(agentDir, identity);
    this.installation = installationOf(identity);
  }

  #npm(): NpmPackage {
    const pi = this.#pi;
    return new NpmPackage(this.installation, {
      exec: (command, args, options) => pi.exec(command, args, options),
      npmCommand: () => pi.getSettings().npmCommand,
      cwd: this.agentDir,
    });
  }

  /** A newer release of the installation on npm. Asked at most once a day, whatever the answer was. */
  async newerVersion(now = Date.now()): Promise<string | undefined> {
    const { packageName, version, bundleEntry, root } = this.installation;
    // Pi itself looks for new commits of a clone.
    const isClone = bundleEntry !== undefined && !root.endsWith(join("node_modules", packageName));
    if (process.env.PI_OFFLINE || isClone) return undefined;
    if (this.#checking) return this.#checking;
    const key = join(this.agentDir, packageName);
    const isKnown = now - (asked.get(key) ?? 0) < DAY_MS;
    // The day is reserved in any case, so that the plugins that share the package stay due together.
    if (!this.log.reserveCheck(now) || isKnown) return undefined;
    asked.set(key, now);
    this.#checking = this.#npm()
      .latest()
      .then((latest) => (latest && compareVersions(latest, version) > 0 ? latest : undefined));
    try {
      return await this.#checking;
    } finally {
      this.#checking = undefined;
    }
  }

  /** Tells the user about a newer release; a hint is worth neither an error nor a crash. */
  async announceUpdate(ctx: ExtensionContext): Promise<void> {
    try {
      if (!ctx.hasUI) return;
      const latest = await this.newerVersion();
      const { product, version } = this.installation;
      if (latest)
        ctx.ui.notify(
          `${product} ${latest} is available (installed ${version}). Run ${slash(this.identity, "update")}.`,
          "info",
        );
    } catch {
      // Pi replaced the session while npm answered.
    }
  }

  async update(ctx: ExtensionCommandContext, stop?: () => Promise<void>): Promise<void> {
    const [{ updatePackage }, { Registrations }] = await Promise.all([updateModule(), sourcesModule()]);
    const identity = this.installation;
    const registrations = new Registrations(ctx, this.agentDir, identity);
    await updatePackage(ctx, { identity, npm: this.#npm(), registrations, ...(stop ? { stop } : {}) });
  }

  /** `plan` is asked for only when the data goes too, since it may ask the user what to keep. */
  async uninstall(
    ctx: ExtensionCommandContext,
    plan: () => UninstallPlan | Promise<UninstallPlan>,
    stop?: () => Promise<void>,
  ): Promise<void> {
    const [{ uninstallPackage }, { Registrations }] = await Promise.all([uninstallModule(), sourcesModule()]);
    const { agentDir, identity } = this;
    const registrations = new Registrations(ctx, agentDir, this.installation);
    await uninstallPackage(ctx, {
      agentDir,
      identity,
      registrations,
      plan,
      ...(stop ? { stop } : {}),
      setModel: (model) => this.#pi.setModel(model),
    });
  }
}

interface MaintenanceOptions {
  stop?(): Promise<void>;
  plan(ctx: ExtensionCommandContext): UninstallPlan | Promise<UninstallPlan>;
}

export function maintenanceCommands(lifecycle: PackageLifecycle, options: MaintenanceOptions): Subcommand[] {
  const whenIdle =
    (task: (ctx: ExtensionCommandContext) => Promise<void>): Subcommand["run"] =>
    async (_input, ctx) => {
      if (ctx.isIdle()) await task(ctx);
      else ctx.ui.notify("Wait until Pi is idle, then retry.", "warning");
    };
  return [
    {
      name: "update",
      about: "Install the latest release in place and reload",
      run: whenIdle((ctx) => lifecycle.update(ctx, options.stop)),
    },
    {
      name: "uninstall",
      about: "Remove the package and its data",
      run: whenIdle((ctx) => lifecycle.uninstall(ctx, () => options.plan(ctx), options.stop)),
    },
  ];
}
