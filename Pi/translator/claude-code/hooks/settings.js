// Pure validation shared by the sandbox controls and the Node bridge.
import { COMMAND, DEFAULTS, FIELDS, featureSummary, LOCKED, THINKING_LEVELS, TOOL } from "./features.js";
export { DEFAULTS };
const KNOWN = new Set([...Object.values(FIELDS), "thinkingLevel", "translatorModel"]);
// The one slash command as the mod registers it. ../SKILL.md lists the same name,
// description and hint before any hook runs; test/claude-skill.test.mjs keeps them equal.
export const COMMAND_SPEC = Object.freeze({
  name: COMMAND,
  description: `${TOOL} settings: Input, Instruction, Output, model and thinking`,
  argumentHint: "[status|help|input|instruction|output|model|thinking]",
});
export const HELP = [
  "/translator — open Translator settings (this session only)",
  "/translator status | help",
  "/translator input|instruction|output [on|off|toggle|status]",
  "/translator model [follow|value]",
  `/translator thinking [${THINKING_LEVELS.join("|")}]`,
  "Native model: follow the current session, or use an alias/full model ID. Pi backend: follow uses Pi’s configured default, or specify provider/model.",
  "Cancel a running translation with the Cancel translation button above the prompt (Ctrl+X, Tab, then Enter) or key 4 in the settings pane. Interrupting Claude stops a prompt’s translation, never an answer’s.",
  "These controls never change the main conversation model or shared configuration.",
].join("\n");

export function parseCommand(args = "") {
  const words = args.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { command: "menu" };
  const [command, arg] = words;
  if (words.length > 2) throw new Error("Too many arguments. Use /translator help.");
  if (command === "status" || command === "help") {
    if (arg) throw new Error(`Use /translator ${command} without arguments.`);
  } else if (Object.hasOwn(FIELDS, command)) {
    if (arg && !["on", "off", "toggle", "status"].includes(arg)) throw new Error("Use on, off, toggle, or status.");
  } else if (command === "thinking") {
    if (arg && !THINKING_LEVELS.includes(arg))
      throw new Error(`Thinking must be one of: ${THINKING_LEVELS.join(", ")}.`);
  } else if (command !== "model") throw new Error("Unknown translation setting. Use /translator help.");
  return { command, arg };
}

function validateModel(value, backend) {
  // Accept host aliases, full IDs (including gateway/Bedrock IDs) and [1m].
  // Availability/allowlists are checked by the host on completion, not by a
  // paid probe. Reject whitespace, control characters and malformed paths.
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    value.length > 512 ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*(?:\[[a-zA-Z0-9]+\])?$/.test(value) ||
    value.endsWith("/") ||
    value.includes("//")
  )
    throw new Error("Model must be a single alias or full model ID, without whitespace.");
  if (value === "follow") return value;
  if (backend === "pi" && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9]/.test(value)) {
    throw new Error("The Pi backend requires provider/model, or follow for Pi’s configured default.");
  }
  return value;
}

// A key this version does not know was saved by an older or newer copy of the
// mod (sessions outlive updates): it is ignored, never a reason to stop translating.
// So is a saved value the configuration no longer accepts (a native model pin
// after a switch to the Pi backend); only a new change (`strict`) is refused.
export function applySettings(base, modes = {}, { strict = false } = {}) {
  if (!modes || typeof modes !== "object" || Array.isArray(modes))
    throw new Error("Session settings must be an object.");
  const config = { ...base };
  for (const key of Object.keys(modes).filter((name) => KNOWN.has(name))) {
    try {
      if (Object.values(FIELDS).includes(key)) {
        if (typeof modes[key] !== "boolean") throw new Error(`${key} must be boolean.`);
        config[key] = modes[key];
      } else if (key === "thinkingLevel") {
        if (!THINKING_LEVELS.includes(modes[key]))
          throw new Error(`Thinking must be one of: ${THINKING_LEVELS.join(", ")}.`);
        config.thinkingLevel = modes[key];
      } else if (key === "translatorModel") {
        const value = validateModel(modes[key], config.claudeBackend);
        if (config.claudeBackend === "pi") {
          const slash = value.indexOf("/");
          config.provider = value === "follow" ? null : value.slice(0, slash);
          config.model = value === "follow" ? null : value.slice(slash + 1);
        } else config.claudeModel = value === "follow" ? null : value;
      }
    } catch (error) {
      if (strict) throw error;
    }
  }
  return config;
}

export function modelSetting(config) {
  return config.claudeBackend === "pi"
    ? config.model
      ? `${config.provider}/${config.model}`
      : "follow"
    : config.claudeModel || "follow";
}
function modelLabel(config) {
  const value = modelSetting(config);
  return value !== "follow"
    ? value
    : config.claudeBackend === "pi"
      ? "follow (Pi configured default)"
      : "follow (current session)";
}
export function summary(config, inputLocked = false) {
  return `${featureSummary(config, inputLocked)}${inputLocked ? ` · ${LOCKED}` : ""} · Model ${modelLabel(config)} · Thinking ${config.thinkingLevel}`;
}
