import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Alert } from "./alert.ts";
import { IDENTITY } from "./identity.ts";
import { CommandHub, notify, UsageError, type Subcommand } from "./kit/command/hub.ts";
import { maintenanceCommands, type PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { dataDirectory } from "./kit/package.ts";
import { settingsCommands } from "./kit/settings/commands.ts";
import type { Settings } from "./settings.ts";

interface CommandParts {
  readonly settings: Settings;
  readonly lifecycle: PackageLifecycle;
  readonly alert: Alert;
}

const REPORT = {
  none: "No alert is configured for this session. Choose a banner, dialog or sound.",
  elsewhere: `Banners, dialogs and sounds need macOS. The terminal bell works here: /${IDENTITY.command} set alert.bell on`,
  bell: "Rang the terminal bell.",
  sound: "Played the selected sound.",
  desktop:
    "macOS was asked to notify you. If nothing appears, allow notifications of Script Editor in System Settings > Notifications, and check Focus.",
};

function noArgs(text: string, name: string): void {
  if (text) throw new UsageError(`Usage: /${IDENTITY.command} ${name}`);
}

export function registerCommands(pi: Pick<ExtensionAPI, "registerCommand">, parts: CommandParts): void {
  const { settings, lifecycle, alert } = parts;
  const turn = (name: string, enabled: boolean): Subcommand => ({
    name,
    about: enabled ? "Tell you when Pi waits" : "Stay silent until you turn it on again",
    run: ({ text }, ctx) => {
      noArgs(text, name);
      settings.set("alert.enabled", enabled);
      notify(ctx, enabled ? "You are told when Pi waits for you." : "Pi waits silently now.");
    },
  });
  const test: Subcommand = {
    name: "test",
    about: "Notify now, to see whether macOS shows it",
    run: ({ text }, ctx) => {
      noArgs(text, "test");
      const told = alert.send("This is how Pi tells you that it waits.", ctx).then(({ problem, action }) => {
        if (action === "cancelled") return;
        const kind = action === "none" && process.platform !== "darwin" ? "elsewhere" : action;
        notify(ctx, problem ?? REPORT[kind], problem ? "error" : "info");
      });
      // Pi takes no message while a command runs, and a dialog can stay open for minutes. A print run ends with it.
      return ctx.hasUI ? undefined : told;
    },
  };
  const about = "Notifications when Pi waits: test, settings, update and uninstall";
  new CommandHub({ identity: IDENTITY, about, bare: "settings" }, [
    test,
    turn("on", true),
    turn("off", false),
    ...settingsCommands(settings, { identity: IDENTITY }),
    ...maintenanceCommands(lifecycle, {
      plan: () => ({
        paths: [dataDirectory(lifecycle.agentDir, IDENTITY)],
        notes: ["A pi-notify command that you linked into your PATH stays; delete the link yourself."],
        freeze: () => {
          settings.freeze();
          alert.stop();
        },
      }),
    }),
  ]).register(pi);
}
