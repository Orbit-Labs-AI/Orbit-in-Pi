#!/usr/bin/env node
import { configPath, DEFAULTS, inputLocked, loadConfig, THINKING_LEVELS, updateConfig } from "./shared/core.mjs";
import { featureSummary, FIELDS, LOCKED, modeValue } from "./shared/features.mjs";
import { isMainModule } from "./shared/file-update.mjs";
import { displayText } from "./shared/preview.mjs";

const FIELDS_WITH_CACHE = { ...FIELDS, cache: "cacheEnabled" };
const USAGE = [
  "Usage: translator [--host pi|claude] [status|help]",
  "       translator [--host pi|claude] input|instruction|output|cache [on|off|toggle|status|inherit]",
  "       translator [--host pi|claude] model [follow|MODEL|status|inherit]",
  `       translator [--host pi|claude] thinking [${THINKING_LEVELS.join("|")}|status|inherit]`,
  "       translator [--host pi|claude] reset [all|input|instruction|output|model|thinking|cache]",
  "       translator install [options]",
  "Unscoped commands change common defaults; --host changes only that host's defaults.",
  "Pi models use provider/model. Claude models use an alias/full ID, or provider/model with claudeBackend=pi.",
  "Unscoped model changes the common Pi-backend pin; use --host claude for a native Claude pin.",
  "model follow explicitly overrides an inherited pin; inherit/reset removes overrides instead.",
  "reset all removes all known defaults in that scope, including backend and timeout; unknown fields are kept.",
  "TRANSLATOR_DISABLE=1 locks effective input OFF, not persisted defaults. No model calls are made.",
].join("\n");

function modelPatch(value, config, host) {
  if (
    value !== "follow" &&
    (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*(?:\[[a-zA-Z0-9]+\])?$/.test(value) ||
      value.length > 512 ||
      value.endsWith("/") ||
      value.includes("//"))
  ) {
    throw new Error("Model must be a single alias or full model ID, without whitespace");
  }
  if (host === "claude" && config.claudeBackend === "native") return { claudeModel: value === "follow" ? null : value };
  if (value === "follow") return { provider: null, model: null };
  const slash = value.indexOf("/");
  if (slash < 1 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value.slice(0, slash)))
    throw new Error("Use model follow or provider/model-id for the Pi backend");
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}

function resetFields(feature, host) {
  if (Object.hasOwn(FIELDS_WITH_CACHE, feature)) return [FIELDS_WITH_CACHE[feature]];
  if (feature === "thinking") return ["thinkingLevel"];
  if (feature === "model") return host === "claude" ? ["provider", "model", "claudeModel"] : ["provider", "model"];
  if (feature === "all") return Object.keys(DEFAULTS);
  throw new Error(USAGE);
}

export function configure(args) {
  let host;
  if (args[0] === "--host") {
    if (args[1] === undefined) throw new Error(USAGE);
    host = args[1];
    args = args.slice(2);
  } else if (args[0]?.startsWith("--host=")) {
    host = args[0].slice(7);
    args = args.slice(1);
  } else if (args[0]?.startsWith("--host")) throw new Error(USAGE);
  if (host !== undefined && !["pi", "claude"].includes(host))
    throw new Error("Translation host must be pi or claude\n" + USAGE);
  const [feature = "status", value, ...extra] = args;
  const toggle = Object.hasOwn(FIELDS_WITH_CACHE, feature);
  if (
    extra.length ||
    (!["status", "help", "--help", "model", "thinking", "reset"].includes(feature) && !toggle) ||
    (["status", "help", "--help"].includes(feature) && value !== undefined)
  )
    throw new Error(USAGE);
  if (feature === "help" || feature === "--help") return USAGE + "\n";
  const action = value ?? (toggle ? "toggle" : feature === "reset" ? "all" : "status");
  if (toggle && !["on", "off", "toggle", "status", "inherit"].includes(action)) throw new Error(USAGE);
  if (feature === "thinking" && ![...THINKING_LEVELS, "status", "inherit"].includes(action)) throw new Error(USAGE);
  const path = configPath();
  if (feature === "reset" || action === "inherit") {
    updateConfig({}, { path, host, reset: resetFields(feature === "reset" ? action : feature, host) });
  } else if (action !== "status") {
    updateConfig(
      (config) => {
        if (toggle) {
          const field = FIELDS_WITH_CACHE[feature];
          // Preserve the legacy CLI's input toggle under the environment lock.
          const current = field === "enabled" && inputLocked() ? false : config[field];
          return { [field]: modeValue(action, current) };
        }
        if (feature === "thinking") return { thinkingLevel: action };
        return modelPatch(action, config, host);
      },
      { path, host },
    );
  }
  const config = loadConfig(path, host);
  const piModel = config.model
    ? displayText(`${config.provider}/${config.model}`)
    : "follow (current Pi session / Pi configured default outside Pi)";
  const claudeModel = config.claudeModel ? displayText(config.claudeModel) : "follow (current Claude session)";
  const selectedClaudeModel =
    config.claudeBackend === "native" ? claudeModel : config.model ? piModel : "follow (Pi configured default)";
  const models =
    host === "pi"
      ? [`Model: ${piModel}`]
      : host === "claude"
        ? [`Model: ${selectedClaudeModel}`, `Claude backend: ${config.claudeBackend}`]
        : [
            `Model (Pi backend): ${piModel}`,
            `Model (native Claude): ${claudeModel}`,
            `Claude backend: ${config.claudeBackend}`,
          ];
  const scope = host
    ? [
        `${host === "pi" ? "Pi" : "Claude"} defaults: ${path}`,
        `Scope: hosts.${host}; unset fields inherit common defaults, then built-ins.`,
        `Overrides in hosts.${host}: ${
          Object.keys(config.hosts?.[host] ?? {})
            .filter((key) => Object.hasOwn(DEFAULTS, key))
            .join(", ") || "none (inherited)"
        }.`,
      ]
    : [
        `Global defaults: ${path}`,
        "Scope: common; host defaults may override these values. Use --host pi or --host claude to inspect them.",
      ];
  return [
    featureSummary(config, inputLocked()) + ` · History reuse ${config.cacheEnabled ? "ON" : "OFF"}`,
    ...models,
    `Thinking: ${config.thinkingLevel}`,
    ...scope,
    "Session slash-command overrides take precedence.",
    ...(inputLocked() ? [LOCKED] : []),
    "",
  ].join("\n");
}
if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "install") {
    // One `translator` command: the npm entry and the local link share it.
    const { main } = await import("./scripts/install.mjs");
    main(args.slice(1)).catch((error) => {
      console.error(`Error: ${error.message}`);
      process.exitCode = 1;
    });
  } else {
    try {
      process.stdout.write(configure(args));
    } catch (error) {
      process.stderr.write(error.message + "\n");
      process.exitCode = 1;
    }
  }
}
