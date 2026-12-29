import { pinnedVersion } from "../kit/lifecycle/versions.ts";
import type { SessionUi } from "../kit/session-ui.ts";
import type { PackageParts } from "./parts.ts";

/** Shown once when Pi starts: what changed, what needs attention and, if asked for, a newer release. */
export async function announceStart(
  { lifecycle, settings, features, accounts }: PackageParts,
  ui: SessionUi,
): Promise<void> {
  const { product, version } = lifecycle.identity;
  const { previous } = lifecycle.log.start();
  const warnings = [...settings.warnings, ...features.flatMap(({ problems }) => problems)];
  const lines = [...(previous ? [`Updated from ${previous}.`] : []), ...accounts.notes, ...warnings];
  if (lines.length) ui.notify([`${product} ${version}`, ...lines].join("\n"), warnings.length ? "warning" : "info");
  // A hint is worth neither an error nor a crash.
  const latest = settings.get("update.check") ? await lifecycle.newerVersion().catch(() => undefined) : undefined;
  if (!latest) return;
  const { installation, agentDir } = lifecycle;
  const { Registrations } = await import("../kit/lifecycle/registrations.ts");
  const copy = ui.read((ctx) => new Registrations(ctx, agentDir, installation).currentInstall);
  const target = `npm:${installation.packageName}`;
  const command =
    copy && pinnedVersion(copy.source)
      ? `pi install ${copy.scope === "project" ? "--local " : ""}${target}@${latest}`
      : `pi update ${target}`;
  ui.notify(
    `${installation.product} ${latest} is available (installed ${installation.version}). Update with: ${command}`,
  );
}
