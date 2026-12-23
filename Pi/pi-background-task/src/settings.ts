import { choice, toggle } from "./kit/settings/setting.ts";
import type { SettingsStore } from "./kit/settings/store.ts";

export const SETTINGS = {
  "rex.panes": toggle(true, {
    group: "Rex",
    label: "Task panes",
    description:
      "Inside Rex, open a pane beside Pi for every new task; it attaches to the task's terminal and closes when the task ends.",
    env: ["PI_BACKGROUND_TASK_REX_PANES", "PI_REX_BG_PANES"],
  }),
  "rex.attach": choice(
    "read-only",
    ["read-only", "interactive"],
    {
      group: "Rex",
      label: "Pane input",
      description: "Read-only panes only show the task; interactive ones also pass your keystrokes to it.",
      env: ["PI_BACKGROUND_TASK_REX_ATTACH", "PI_REX_BG_PANES_MODE"],
    },
    { ro: "read-only", rw: "interactive" },
  ),
  "commands.aliases": toggle(false, {
    group: "Commands",
    label: "Short commands",
    description: "Also register /bg-tasks, /bg-attach, /bg-clear and /bg-panes.",
    reload: true,
  }),
  "update.check": toggle(false, {
    group: "Updates",
    label: "Update check",
    description: "Look for a newer release on npm when Pi starts, at most once a day.",
  }),
};

export type Settings = SettingsStore<typeof SETTINGS>;
