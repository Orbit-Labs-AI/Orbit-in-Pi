import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ExtraUsageWarning } from "../accounts/extra-usage.ts";
import { UNINSTALL_FLAG } from "../identity.ts";
import { lazy } from "../kit/lazy.ts";
import { SessionUi } from "../kit/session-ui.ts";
import type { PackageParts } from "./parts.ts";

const extraUsageModule = lazy(() => import("../accounts/extra-usage.ts"), "tui");
const startupModule = lazy(() => import("./startup.ts"), "tui");
const uninstallModule = lazy(() => import("./uninstall.ts"), "tui");

/**
 * What Pi Models shows, in the terminal interface only: other sessions load none of it. The context is read before any
 * wait, since Pi may have replaced the session after it, and an unhandled error would end Pi.
 */
export class TerminalSession {
  readonly #parts: PackageParts;
  readonly #ui = new SessionUi();
  #extraUsage: Promise<ExtraUsageWarning> | undefined;
  #ended = false;

  constructor(parts: PackageParts) {
    this.#parts = parts;
  }

  get ended(): boolean {
    return this.#ended;
  }

  /** `accountsStarted` ends when the start notice can say what became of the accounts. */
  async start(ctx: ExtensionContext, accountsStarted: Promise<void>): Promise<void> {
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    this.#ui.attach(ctx);
    this.modelSelected(ctx.model?.provider, ctx);
    if (this.#parts.pi.getFlag(UNINSTALL_FLAG) === true) {
      const [{ askToUninstall }] = await Promise.all([uninstallModule(), accountsStarted]);
      if (this.#ended || askToUninstall(ctx, this.#parts, this.#ui)) return;
    }
    const [{ announceStart }] = await Promise.all([startupModule(), accountsStarted]);
    if (!this.#ended) void announceStart(this.#parts, this.#ui);
  }

  modelSelected(provider: string | undefined, { mode, modelRegistry }: ExtensionContext): void {
    const channel = this.#parts.accounts.find(provider);
    if (mode !== "tui" || channel?.base !== "anthropic") return;
    this.#extraUsage ??= extraUsageModule().then(
      ({ ExtraUsageWarning }) => new ExtraUsageWarning(this.#parts.pi, this.#ui),
    );
    this.#extraUsage.then((warning) => warning.check(channel, modelRegistry)).catch(() => undefined);
  }

  end(): void {
    this.#ended = true;
    this.#ui.detach();
  }
}
