import { parseSlotPatterns } from "./host/slot-patterns.ts";
import { IDENTITY } from "./identity.ts";
import { count, Setting, toggle } from "./kit/settings/setting.ts";
import { SettingsStore } from "./kit/settings/store.ts";

class SlotList extends Setting<string> {
  readonly allowed = "names of auth.json slots separated by commas, where * stands for any text";

  decode(stored: unknown): string | undefined {
    return typeof stored === "string" ? parseSlotPatterns(stored).join(", ") || undefined : undefined;
  }

  parse(input: string): string | undefined {
    return this.decode(input);
  }
}

/** There is no command for them: people edit config.json, which is read when Pi loads the package. */
export const SETTINGS = {
  "accounts.enabled": toggle(true, {
    group: "Accounts",
    label: "Several accounts",
    description: "Register the accounts and the /login entry that adds the next one.",
    reload: true,
  }),
  "decisions.enabled": toggle(true, {
    group: "Decisions",
    label: "Gemini Decision 1",
    description: "Register google-decisions/gemini-decision-1 for models.classify().",
    reload: true,
  }),
  "decisions.slots": new SlotList("google, google-api-*", {
    group: "Decisions",
    label: "Key slots",
    description: "The auth.json slots whose API keys form the pool; * stands for any text.",
    reload: true,
  }),
  "decisions.timeoutSec": count(
    30,
    { min: 5, max: 300 },
    {
      group: "Decisions",
      label: "Seconds per key",
      description: "How long one request may take with one key before the next key is tried.",
      reload: true,
    },
  ),
  "update.check": toggle(false, {
    group: "Updates",
    label: "Look for updates",
    description: "Ask npm for a newer release when Pi starts, at most once a day.",
    reload: true,
  }),
};

export type Settings = SettingsStore<typeof SETTINGS>;

export function openSettings(agentDir: string): Settings {
  return new SettingsStore(SETTINGS, { agentDir, identity: IDENTITY }).load();
}
