import type { SessionUi } from "../kit/session-ui.ts";
import type { PackageParts } from "./parts.ts";

/** Shown once when Pi starts: what changed, what needs attention and, if asked for, a newer release. */
export async function announceStart(
  { lifecycle, settings, features, accounts }: PackageParts,
  ui: SessionUi,
): Promise<void> {
  const { product, version, packageName } = lifecycle.identity;
  const { previous } = lifecycle.log.start();
  const warnings = [...settings.warnings, ...features.flatMap(({ problems }) => problems)];
  const lines = [...(previous ? [`Updated from ${previous}.`] : []), ...accounts.notes, ...warnings];
  if (lines.length) ui.notify([`${product} ${version}`, ...lines].join("\n"), warnings.length ? "warning" : "info");
  // A hint is worth neither an error nor a crash.
  const latest = settings.get("update.check") ? await lifecycle.newerVersion().catch(() => undefined) : undefined;
  if (latest)
    ui.notify(
      `${product} ${latest} is available (installed ${version}). Update with: pi install npm:${packageName}@${latest}`,
    );
}
