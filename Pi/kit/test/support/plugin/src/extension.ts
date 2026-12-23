import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CommandHub } from "./kit/command/hub.ts";
import { loadRest } from "./kit/lazy.ts";
import { maintenanceCommands, PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { dataDirectory, definePackage } from "./kit/package.ts";
import { SessionUi } from "./kit/session-ui.ts";
import { settingsCommands } from "./kit/settings/commands.ts";
import { choice, toggle } from "./kit/settings/setting.ts";
import { SettingsStore } from "./kit/settings/store.ts";

const identity = definePackage(import.meta.url, { product: "Kit Sample", command: "sample", dataDir: "pi-kit-sample" });
const about = (label: string) => ({ group: "Sample", label, description: `About ${label}.` });

/** The smallest plugin that has everything the kit gives one: it runs in the real Pi in the end-to-end tests. */
export default function sample(pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const store = new SettingsStore(
    { "sample.on": toggle(true, about("Switch")), "sample.side": choice("right", ["right", "left"], about("Side")) },
    { agentDir, identity },
  ).load();
  const lifecycle = new PackageLifecycle(pi, agentDir, identity);
  const ui = new SessionUi();
  lifecycle.register(pi);
  store.subscribe((keys) => ui.status("sample", `changed ${keys.join(", ")}`));
  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode === "tui") await loadRest(0);
    lifecycle.log.start();
    ui.attach(ctx);
    ui.status("sample", "sample is ready");
  });
  new CommandHub({ identity, about: "The kit's sample plugin", bare: "settings" }, [
    ...settingsCommands(store, { identity }),
    ...maintenanceCommands(lifecycle, {
      plan: () => ({ paths: [dataDirectory(agentDir, identity)], freeze: () => store.freeze() }),
    }),
  ]).register(pi);
}
