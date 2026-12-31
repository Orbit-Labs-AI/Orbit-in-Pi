import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "./identity.ts";
import { isRecord, type JsonRecord } from "./kit/json.ts";
import { choice, count, text, toggle } from "./kit/settings/setting.ts";
import { SettingsStore, type KeyOf, type SettingValues } from "./kit/settings/store.ts";
import { fileStamp } from "./state/files.ts";

const DEFAULT_MODEL = "gemini-4-neon";
const MAX_MINUTES = 1_440;
/** Nobody can stop a run without a terminal, so its turns end by themselves. */
const TURN_CAP_MINUTES = process.stdout.isTTY || process.stdin.isTTY ? 0 : 20;

/** The current environment variable takes precedence over its earlier spelling. */
const variables = (name: string): string[] => [`PI_ANTIGRAVITY_${name}`, `ORBIT_AGY_${name}`];

const SCHEMA = {
  "acp.profile": choice(
    "auto",
    ["auto", "strict", "orchestration"],
    {
      group: "ACP",
      label: "Profile",
      description:
        "auto keeps the codemode-only carrier and switches to AGY's native orchestration for /swarm, /boost …; strict or orchestration pin one.",
      env: variables("PROFILE"),
      formerly: ["profile"],
    },
    { native: "orchestration" },
  ),
  "acp.mode": choice(
    "accept-edits",
    ["default", "accept-edits", "auto", "plan", "always-proceed"],
    {
      group: "ACP",
      label: "Mode",
      description:
        "AGY permission mode for the next turn; always-proceed approves every non-plan tool call without asking.",
      env: variables("MODE"),
      formerly: ["mode"],
    },
    { bypass: "always-proceed", yolo: "always-proceed" },
  ),
  "acp.sessionTimeoutMs": count(
    20_000,
    { min: 1_000, max: 300_000, steps: [10_000, 20_000, 60_000, 120_000] },
    {
      group: "ACP",
      label: "RPC timeout (ms)",
      description: "Timeout of one ACP session request.",
      env: variables("SESSION_TIMEOUT_MS"),
      formerly: ["sessionTimeoutMs"],
    },
  ),
  "acp.turnTimeoutMin": count(
    TURN_CAP_MINUTES,
    { min: 0, max: MAX_MINUTES, steps: [0, 20, 60] },
    {
      group: "ACP",
      label: "Turn cap (min)",
      description: "Overall limit of one turn; 0 disables it (default in the TUI, 20 headless).",
      env: variables("TURN_TIMEOUT_MIN"),
      formerly: ["turnTimeoutMin"],
      // The default of a terminal is not that of a run without one, so a chosen value is kept even where it is the same.
      keepDefault: true,
    },
  ),
  "acp.inactivityTimeoutMin": count(
    5,
    { min: 0, max: MAX_MINUTES, steps: [0, 5, 15] },
    {
      group: "ACP",
      label: "Stall guard (min)",
      description: "Abort a turn after this long without any event; 0 disables it.",
      env: variables("INACTIVITY_TIMEOUT_MIN"),
      formerly: ["inactivityTimeoutMin"],
    },
  ),
  "acp.strictFallback": toggle(false, {
    group: "ACP",
    label: "Strict fallback",
    description:
      "When the codemode-only carrier cannot start, run the turn with AGY's own prompt and tools instead of failing it.",
    env: ["PI_ANTIGRAVITY_STRICT_FALLBACK"],
    formerly: ["strictFallback"],
  }),
  "model.default": text(
    DEFAULT_MODEL,
    {
      group: "Model",
      label: "Fallback model",
      description:
        "Fallback model slug used only when an AGY command (/swarm, /boost …) runs from a non-antigravity model. Use Pi's /model and /thinking (Shift+Tab) for normal selection.",
      env: variables("MODEL"),
      formerly: ["defaultModel"],
    },
    { allowed: "a model slug, or none for the default", normalize: (slug) => slug.trim() || DEFAULT_MODEL },
  ),
  "tools.codemodeOnly": toggle(true, {
    group: "Tools",
    label: "Codemode only",
    description:
      "AGY reaches Pi's tools only through codemode, like Pi's own codemode-only mode; AGY's own prompt and tools stay hidden.",
    env: variables("STRICT_CODEMODE"),
    formerly: ["strictCodemode"],
  }),
  "steer.mode": choice("concurrent", ["concurrent", "interrupt"], {
    group: "Steering",
    label: "Steering",
    description:
      "concurrent sends a steer into the running AGY turn; interrupt cancels it and starts again with the steer.",
    env: variables("STEER_MODE"),
    formerly: ["steerMode"],
  }),
  "rex.swarmPane": toggle(true, {
    group: "Rex",
    label: "Swarm pane",
    description: "Open AGY's bee Swarm board in a right-hand Rex pane when a Swarm starts.",
    env: variables("AUTO_SWARM_PANE"),
    formerly: ["autoOpenSwarmPane"],
  }),
  "commands.native": toggle(false, {
    group: "Commands",
    label: "Native commands",
    description:
      "Register AGY's commands (/swarm, /boost, /teamwork, /goal …) at the top level; off keeps them under /agy.",
    reload: true,
    formerly: ["nativeCommands"],
  }),
  "agy.binary": text("", {
    group: "Commands",
    label: "agy binary",
    description: "Absolute path of the agy CLI; empty finds ~/.local/bin/agy or agy on PATH (AGY_BIN overrides).",
    env: ["AGY_BIN"],
    formerly: ["agyBinary"],
  }),
  "agy.update": toggle(true, {
    group: "Updates",
    label: "Update agy",
    description:
      "Run agy's own updater when Pi starts, at most once a day; idle AGY processes then move to the new release.",
    env: ["PI_ANTIGRAVITY_AGY_UPDATE"],
    formerly: ["agyUpdate"],
  }),
  "quota.track": toggle(true, {
    group: "Usage",
    label: "Quota tracking",
    description:
      "After AGY work, read the account's quota from AGY (agy usage, no model call) and show what is left and what this session used in Pi Metrics.",
    env: ["PI_ANTIGRAVITY_QUOTA_TRACK"],
    formerly: ["quotaTrack"],
  }),
  "update.check": toggle(false, {
    group: "Updates",
    label: "Update check",
    description: "Look for a newer npm release when Pi starts, at most once a day.",
    formerly: ["updateCheck"],
  }),
} as const;

/** Flat files accepted command-style spellings. Convert just what the file says, before environment overrides apply. */
function migrate(record: JsonRecord, from: number): void {
  if (from !== 0) return;
  delete record.defaultThinking;
  for (const [key, setting] of Object.entries(SCHEMA)) {
    const former = setting.text.formerly?.find((name) => Object.hasOwn(record, name));
    if (!former) continue;
    const [group, name] = key.split(".");
    if (!group || !name) continue;
    const section = record[group] ?? {};
    if (!isRecord(section)) throw new Error(`Cannot migrate ${former}: ${group} is not an object.`);
    const raw = record[former];
    delete record[former];
    if (Object.hasOwn(section, name) || raw === null || raw === "") continue;
    const input = typeof raw === "string" ? raw.trim() : raw;
    const literal = typeof input === "string" || (typeof input === "number" && typeof setting.fallback === "boolean");
    const value = setting.decode(input) ?? (literal ? setting.parse(String(input)) : undefined) ?? raw;
    if (!setting.text.keepDefault && value === setting.fallback) continue;
    section[name] = value;
    record[group] = section;
  }
}

type Schema = typeof SCHEMA;
export type SettingKey = KeyOf<Schema>;
type Settings = SettingValues<Schema>;
export type AgyMode = Settings["acp.mode"];
export type SteerMode = Settings["steer.mode"];

/** What most of the code needs of the settings. */
export interface SettingsReader {
  get<K extends SettingKey>(key: K): Settings[K];
}

/** The settings as the file has them now: another Pi, or the user in an editor, may have changed it since the last look. */
export class AgySettings extends SettingsStore<Schema> implements SettingsReader {
  #seen: string | undefined;

  constructor(agentDir: string = getAgentDir()) {
    super(SCHEMA, { agentDir, identity: IDENTITY, environment: "override", migrate });
  }

  override load(): this {
    this.#seen = fileStamp(this.file);
    return super.load();
  }

  override get<K extends SettingKey>(key: K): Settings[K] {
    this.#refresh();
    return super.get(key);
  }

  override section(name: string): unknown {
    this.#refresh();
    return super.section(name);
  }

  #refresh(): void {
    if (this.#seen === undefined || fileStamp(this.file) !== this.#seen) this.load();
  }
}
