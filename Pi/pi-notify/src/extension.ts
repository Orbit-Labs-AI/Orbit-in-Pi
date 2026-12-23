import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Alert, waitsForUser } from "./alert.ts";
import { registerCommands } from "./commands.ts";
import { IDENTITY } from "./identity.ts";
import { PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { SessionUi } from "./kit/session-ui.ts";
import { SettingsStore } from "./kit/settings/store.ts";
import { SETTINGS } from "./settings.ts";

export default function piNotify(pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const settings = new SettingsStore(SETTINGS, { agentDir, identity: IDENTITY }).load();
  const lifecycle = new PackageLifecycle(pi, agentDir, IDENTITY);
  const ui = new SessionUi();
  const alert = new Alert((command, args, options) => pi.exec(command, args, options), settings);

  lifecycle.register(pi);
  registerCommands(pi, { settings, lifecycle, alert });

  pi.on("session_start", (_event, ctx) => {
    ui.attach(ctx);
    lifecycle.log.start();
    for (const warning of settings.warnings) ui.notify(warning, "warning");
    if (settings.get("update.check")) void lifecycle.announceUpdate(ctx);
  });
  // Not agent_end: Pi can still retry or go on with a queued message after it. Pi waits for this handler, so the alert
  // goes its own way.
  pi.on("agent_settled", ({ aborted }, ctx) => {
    if (!settings.get("alert.enabled") || !waitsForUser(aborted, ctx)) return;
    void alert.send("Ready for input", ctx).then(({ problem }) => {
      if (problem) ui.notify(`${IDENTITY.product}: ${problem}`, "warning");
    });
  });
  pi.on("session_shutdown", () => {
    ui.detach();
    alert.stop();
  });
}
