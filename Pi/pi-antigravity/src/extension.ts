import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ABOUT, IDENTITY } from "./identity.ts";
import { lazy } from "./kit/lazy.ts";
import { PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { isShortRun, Plugin } from "./plugin.ts";
import { allowStateWrites } from "./state/files.ts";
import { registerDrawing } from "./transcript/registration.ts";

const commandsModule = lazy(() => import("./commands.ts"));
const notesModule = lazy(() => import("./start-notes.ts"));

export default async function antigravity(pi: ExtensionAPI): Promise<void> {
  allowStateWrites();
  const lifecycle = new PackageLifecycle(pi, getAgentDir(), IDENTITY);
  const plugin = await Plugin.for(pi);
  const { settings, accounts, catalog, providers, host } = plugin;
  await catalog.start({ shortRun: isShortRun() });
  providers.sync();
  lifecycle.register(pi);
  await registerDrawing(pi);

  const commands = async () => (await commandsModule()).commandHub(plugin, lifecycle);
  pi.registerCommand(IDENTITY.command, {
    description: ABOUT,
    getArgumentCompletions: async (prefix) => (await commands()).complete(prefix),
    handler: async (args, ctx) => (await commands()).run(args, ctx),
  });
  if (settings.get("commands.native")) {
    const hub = await commands();
    for (const name of (await commandsModule()).NATIVE) hub.registerAlias(pi, name, name);
  }

  pi.on("session_start", async (event, ctx) => {
    await plugin.sessionStarted(event, ctx);
    if (ctx.mode !== "tui") return;
    const { previous } = lifecycle.log.start();
    const { announceStart } = await notesModule();
    announceStart(host.session, { previous, warnings: [...settings.warnings, ...accounts.warnings] });
    if (settings.get("update.check")) void lifecycle.announceUpdate(ctx);
  });

  // Until something needs AGY there is no runtime, and nothing for these events to do.
  pi.on("input", async (event, ctx) => (await plugin.runtime?.events.input(event, ctx)) ?? { action: "continue" });
  pi.on("model_select", async (event, ctx) => {
    if (accounts.has(event.model.provider)) await plugin.load();
    plugin.runtime?.events.modelSelected(event, ctx);
  });
  pi.on("session_before_switch", (_event, ctx) => plugin.runtime?.events.beforeSwitch(ctx));
  pi.on("session_before_fork", (event, ctx) => plugin.runtime?.events.beforeFork(event, ctx));
  pi.on("session_before_compact", (event, ctx) => plugin.runtime?.events.beforeCompact(event, ctx));
  pi.on("session_compact", (_event, ctx) => plugin.runtime?.events.compacted(ctx));
  pi.on("session_compact_failed", () => plugin.runtime?.events.compactFailed());
  pi.on("turn_start", (_event, ctx) => plugin.runtime?.events.turnStarted(ctx));
  pi.on("agent_end", (event, ctx) => plugin.runtime?.events.agentEnded(event, ctx));
  pi.on("agent_settled", (event, ctx) => plugin.runtime?.events.agentSettled(event, ctx));
  pi.on("session_tree", async (event, ctx) => {
    if (plugin.hasConversations(ctx)) await plugin.load();
    await plugin.runtime?.events.treeChanged(event, ctx);
  });
  pi.on("session_shutdown", async (event, ctx) => {
    await plugin.runtime?.events.shutdown(event, ctx);
    host.session.detach();
  });
}
