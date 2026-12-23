import { choice, count, toggle } from "./kit/settings/setting.ts";
import type { SettingsStore } from "./kit/settings/store.ts";

/** What macOS has in /System/Library/Sounds. */
const SOUNDS = [
  "Basso",
  "Blow",
  "Bottle",
  "Frog",
  "Funk",
  "Glass",
  "Hero",
  "Morse",
  "Ping",
  "Pop",
  "Purr",
  "Sosumi",
  "Submarine",
  "Tink",
] as const;
const NO_SOUND = "none";
const typed = Object.fromEntries(SOUNDS.map((sound) => [sound.toLowerCase(), sound]));

export const SETTINGS = {
  "alert.enabled": toggle(true, {
    group: "Alert",
    label: "When Pi waits",
    description: "Tell you when a run is over and Pi waits for you.",
  }),
  "alert.mode": choice("banner", ["banner", "dialog", "both", "silent"], {
    group: "Alert",
    label: "Kind",
    description:
      "A banner of Notification Center, a dialog in the middle of the screen, both, or only the sound and the bell.",
  }),
  "alert.sound": choice(
    "Glass",
    [NO_SOUND, ...SOUNDS],
    { group: "Alert", label: "Sound", description: "The macOS sound that is played once." },
    typed,
  ),
  "alert.bell": toggle(false, {
    group: "Alert",
    label: "Terminal bell",
    description: "Also ring the bell of the terminal Pi runs in. Many terminals mark their tab or bounce in the Dock.",
  }),
  "dialog.seconds": count(
    15,
    { min: 1, max: 300, steps: [5, 15, 30, 60, 300] },
    { group: "Dialog", label: "Closes after", description: "How many seconds a dialog stays open." },
  ),
  "update.check": toggle(false, {
    group: "Updates",
    label: "Update check",
    description: "Look for a newer release on npm when Pi starts, at most once a day.",
  }),
};

export type Settings = SettingsStore<typeof SETTINGS>;
