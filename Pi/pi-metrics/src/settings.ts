import { isRecord } from "./kit/json.ts";
import { choice, count, shortcut, text, toggle } from "./kit/settings/setting.ts";
import type { SettingsStore } from "./kit/settings/store.ts";

/** The words of `thinking.words`; Chinese and Japanese commas separate them too. */
export function wordList(value: string): string[] {
  const words = value.split(/[,，、]/).map((word) => word.trim());
  return [...new Set(words.filter(Boolean))];
}

export const SETTINGS = {
  "footer.enabled": toggle(true, {
    group: "Footer",
    label: "Metrics footer",
    description:
      "Replace Pi's footer with live TTFT, TPS, tokens, cache and cost (--metrics-no-footer turns it off for one run).",
  }),
  "footer.collapsed": toggle(false, {
    group: "Footer",
    label: "Start collapsed",
    description: "Start with the one-line footer; the footer shortcut or a click expands it.",
  }),
  "thinking.indicator": toggle(true, {
    group: "Thinking",
    label: "Indicator",
    description: 'While the model thinks, show a pulsing glyph and changing words in place of Pi\'s "Working".',
  }),
  "thinking.words": text(
    "",
    {
      group: "Thinking",
      label: "Your words",
      description:
        "Words the indicator picks from, separated by commas. None shows the built-in ones, which change with the length of the thinking.",
    },
    { allowed: "words separated by commas, or none", normalize: (input) => wordList(input).join(", ") },
  ),
  "pane.side": choice("right", ["right", "left", "below"], {
    group: "Dashboard",
    label: "Rex side",
    description: "Where /metrics pane opens the live dashboard in Rex.",
  }),
  "pane.ratio": count(
    42,
    { min: 20, max: 70, steps: [30, 42, 50, 60] },
    { group: "Dashboard", label: "Rex width %", description: "Share of Pi's space the dashboard pane takes." },
  ),
  "keys.footer": shortcut(
    { mac: "ctrl+shift+m", other: "alt+m" },
    { group: "Shortcuts", label: "Footer", description: "Collapse or expand the footer." },
  ),
  // Pi reserves Ctrl+Shift+D for its debug log.
  "keys.dashboard": shortcut(
    { mac: "ctrl+shift+b", other: "alt+shift+m" },
    {
      group: "Shortcuts",
      label: "Dashboard",
      description: "Open or close the live dashboard (Rex side pane, or an overlay elsewhere).",
    },
  ),
  "recording.samples": toggle(false, {
    group: "Recording",
    label: "Rate samples",
    description:
      "Also save each response's output rate every 250 ms in the session, for offline analysis (roughly 25–35 KB per minute of continuous streaming, including character counts; varies with timing).",
  }),
  "summary.print": toggle(false, {
    group: "Summary",
    label: "Print-mode summary",
    description:
      "End a print (-p) or JSON run with a short summary on stderr; stdout stays untouched (--metrics-summary does this for one run).",
  }),
  "update.check": toggle(false, {
    group: "Updates",
    label: "Update check",
    description: "Look for a newer npm release when Pi starts, at most once a day.",
  }),
};

export type MetricsSettings = SettingsStore<typeof SETTINGS>;

export const ACCOUNTS_MOVED =
  "Account channels moved to Pi Models: install it with pi install npm:@orbit-labs-ai/pi-models; accounts then sign in through Pi's /login and are listed in ~/.pi/agent/pi-models/config.json. It moves the channels left in ~/.pi/agent/pi-metrics/config.json on its first start.";

/** Account channels an earlier release kept in this file; Pi Models moves them on its first start. */
export function hasLeftoverAccounts(store: MetricsSettings): boolean {
  const accounts = store.section("accounts");
  if (!isRecord(accounts)) return false;
  const { channels, labels } = accounts;
  return (Array.isArray(channels) && channels.length > 0) || (isRecord(labels) && Object.keys(labels).length > 0);
}
