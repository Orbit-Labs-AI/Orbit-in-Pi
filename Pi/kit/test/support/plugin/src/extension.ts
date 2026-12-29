import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CommandHub } from "./kit/command/hub.ts";
import { lazy, loadRest } from "./kit/lazy.ts";
import { maintenanceCommands, PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { dataDirectory, definePackage } from "./kit/package.ts";
import { SessionUi } from "./kit/session-ui.ts";
import { settingsCommands } from "./kit/settings/commands.ts";
import { choice, toggle } from "./kit/settings/setting.ts";
import { SettingsStore } from "./kit/settings/store.ts";

export const identity = definePackage(import.meta.url, {
  product: "Kit Sample",
  command: "sample",
  dataDir: "pi-kit-sample",
});
const about = (label: string) => ({ group: "Sample", label, description: `About ${label}.` });

const notes = lazy(() => import("./notes.ts"), "tui");

/** The smallest plugin that has everything the kit gives one: it runs in the real Pi in the end-to-end tests. */
export default function sample(pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const store = new SettingsStore(
    { "sample.on": toggle(true, about("Switch")), "sample.side": choice("right", ["right", "left"], about("Side")) },
    { agentDir, identity },
  ).load();
  const lifecycle = new PackageLifecycle(pi, agentDir, identity);
  const ui = new SessionUi();
  store.subscribe((keys) => ui.status("sample", `changed ${keys.join(", ")}`));
  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode === "tui") await loadRest(0);
    lifecycle.log.start();
    ui.attach(ctx);
    ui.status("sample", "sample is ready");
  });
  new CommandHub({ identity, about: "The kit's sample plugin", bare: "settings" }, [
    {
      name: "notes",
      about: "Read the notes",
      run: async (_input, ctx) =>
        ui.status("sample", `picked ${(await (await notes()).pickNote(ctx.ui)) ?? "nothing"}`),
    },
    ...settingsCommands(store, { identity }),
    ...maintenanceCommands(lifecycle, {
      plan: () => ({ paths: [dataDirectory(agentDir, identity)], freeze: () => store.freeze() }),
    }),
  ]).register(pi);
}
