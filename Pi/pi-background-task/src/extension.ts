import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { registerCommands } from "./commands.ts";
import { IDENTITY } from "./identity.ts";
import { PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { SessionUi } from "./kit/session-ui.ts";
import { SettingsStore } from "./kit/settings/store.ts";
import { TaskSession } from "./session/session.ts";
import { SETTINGS } from "./settings.ts";
import { registerTools } from "./tools/register.ts";
import { registerRenderers } from "./transcript/render.ts";

export default function backgroundTask(pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const settings = new SettingsStore(SETTINGS, { agentDir, identity: IDENTITY, environment: "fallback" }).load();
  const lifecycle = new PackageLifecycle(pi, agentDir, IDENTITY);
  const ui = new SessionUi();
  const session = new TaskSession({ pi, settings, ui });

  registerTools(pi, () => session.tasks());
  registerCommands(pi, { settings, lifecycle, session });
  const key = settings.get("keys.tasks");
  if (key)
    pi.registerShortcut(key as KeyId, {
      description: "Toggle the newest background task",
      handler: () => session.newest(),
    });

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode === "tui") await registerRenderers(pi);
    ui.attach(ctx);
    lifecycle.log.start();
    for (const warning of settings.warnings) ui.notify(warning, "warning");
    if (settings.get("update.check")) void lifecycle.announceUpdate(ctx);
    await session.start(ctx);
  });
  pi.on("message_start", ({ message }) => (message.role === "user" ? session.sent() : undefined));
  pi.on("agent_settled", () => session.settled());
  pi.on("session_tree", () => session.moved());
  pi.on("session_shutdown", async ({ reason }) => {
    await session.end(reason === "quit");
    ui.detach();
  });
}
