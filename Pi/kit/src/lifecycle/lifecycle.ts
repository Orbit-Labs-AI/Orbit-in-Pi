import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Subcommand } from "../command/hub.ts";
import { lazy } from "../lazy.ts";
import { installationOf, slash, type PackageIdentity } from "../package.ts";
import { registerChangelogNotice } from "./changelog-notice.ts";
import { NpmPackage } from "./npm.ts";
import { VersionLog } from "./record.ts";
import type { UninstallPlan } from "./uninstall.ts";
import { compareVersions } from "./versions.ts";

const updateModule = lazy(() => import("./update.ts"));
const uninstallModule = lazy(() => import("./uninstall.ts"));
const sourcesModule = lazy(() => import("./registrations.ts"));

type LifecycleHost = Pick<ExtensionAPI, "exec" | "getSettings" | "setModel">;

export class PackageLifecycle {
  readonly identity: PackageIdentity;
  readonly agentDir: string;
  readonly log: VersionLog;
  readonly #pi: LifecycleHost;
  readonly #installation: PackageIdentity;
  #checking?: Promise<string | undefined>;

  constructor(pi: LifecycleHost, agentDir: string, identity: PackageIdentity) {
    this.#pi = pi;
    this.agentDir = agentDir;
    this.identity = identity;
    this.log = new VersionLog(agentDir, identity);
    this.#installation = installationOf(identity);
  }

  #npm(identity: PackageIdentity): NpmPackage {
    const pi = this.#pi;
    return new NpmPackage(identity, {
      exec: (command, args, options) => pi.exec(command, args, options),
      npmCommand: () => pi.getSettings().npmCommand,
      cwd: this.agentDir,
    });
  }

  /** Call when the extension loads. */
  register(pi: Pick<ExtensionAPI, "on" | "appendEntry" | "registerEntryRenderer">): void {
    registerChangelogNotice(pi, this.agentDir, this.#installation);
  }

  /** A newer release on npm. Asked at most once a day, whatever the answer was. */
  async newerVersion(now = Date.now()): Promise<string | undefined> {
    if (process.env.PI_OFFLINE || (this.#installation.bundleEntry && this.#pi.getSettings().packages?.length))
      return undefined;
    if (this.#checking) return this.#checking;
    if (!this.log.reserveCheck(now)) return undefined;
    this.#checking = this.#npm(this.identity)
      .latest()
      .then((latest) => (latest && compareVersions(latest, this.identity.version) > 0 ? latest : undefined));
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
      const { product, version } = this.identity;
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
    const identity = this.#installation;
    const registrations = new Registrations(ctx, this.agentDir, identity);
    await updatePackage(ctx, { identity, npm: this.#npm(identity), registrations, ...(stop ? { stop } : {}) });
  }

  async uninstall(ctx: ExtensionCommandContext, plan: UninstallPlan): Promise<void> {
    const [{ uninstallPackage }, { Registrations }] = await Promise.all([uninstallModule(), sourcesModule()]);
    const { agentDir, identity } = this;
    const registrations = new Registrations(ctx, agentDir, this.#installation);
    await uninstallPackage(ctx, {
      agentDir,
      identity,
      registrations,
      plan,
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
      run: whenIdle(async (ctx) => lifecycle.uninstall(ctx, await options.plan(ctx))),
    },
  ];
}
