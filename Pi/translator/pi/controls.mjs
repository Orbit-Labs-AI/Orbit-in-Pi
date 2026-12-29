import { inputLocked, loadConfig, validateConfig } from "../shared/core.mjs";
import { COMMAND, FEATURES, featureSummary, LOCKED, modeValue, THINKING_LEVELS, TOOL } from "../shared/features.mjs";
import { displayText } from "../shared/preview.mjs";
import { shortcuts } from "./keys.mjs";
import { translationModel } from "./model.mjs";
import { createScope } from "./scope.mjs";
import { usageSummary } from "./usage.mjs";

export const STATE_TYPE = "translation-mode";
const SHORT = { input: "In", instruction: "Instr", output: "Out" };
export const CONTROLS = FEATURES.map(({ id, field, label, description }) => ({
  command: id,
  short: SHORT[id],
  field,
  label,
  description,
}));
export const WIDGET_KEY = "translation-controls";
const PATCH_FIELDS = [...CONTROLS.map(({ field }) => field), "provider", "model", "thinkingLevel"];
const help = (labels) =>
  [
    "/translator — open Translator settings (TUI)",
    "/translator status|help",
    "/translator usage — what translations used in this session (part of Pi's totals)",
    "/translator input|instruction|output [on|off|toggle|status]",
    "/translator model [follow|provider/model-id]",
    `/translator thinking [${THINKING_LEVELS.join("|")}]`,
    ...CONTROLS.filter(({ command }) => labels[command]).map(
      ({ command, label }) => `${labels[command]} toggles ${label}.`,
    ),
    ...(labels.cancel ? [`${labels.cancel} cancels pending input and output translations.`] : []),
    "Settings follow this session branch; file defaults and the forced input-disable environment lock still apply.",
    "The main model and its thinking level are never changed.",
  ].join("\n");

// A branch saves only overrides. The model and provider must change together.
function statePatch(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid translation state");
  const patch = Object.fromEntries(
    PATCH_FIELDS.filter((field) => Object.hasOwn(data, field)).map((field) => [field, data[field]]),
  );
  if (Object.hasOwn(patch, "provider") !== Object.hasOwn(patch, "model"))
    throw new Error("Set both provider and model");
  return patch;
}

export function translatorStatus(ctx, config, thinkingLevel) {
  const selected = config.model ? `${config.provider}/${config.model}` : "Follow session";
  let model;
  try {
    model = translationModel(ctx, config);
  } catch {
    /* Report an unavailable pin, never silently follow. */
  }
  const actual = model ? `${model.provider}/${model.id}` : "unavailable";
  const effective = model ? thinkingLevel(model, config.thinkingLevel) : "unavailable";
  const reason = !model
    ? "model unavailable"
    : !model.reasoning
      ? "non-reasoning model"
      : effective !== config.thinkingLevel
        ? "clamped to model support"
        : "supported";
  return { model, selected, actual, effective, reason, requested: config.thinkingLevel };
}

export function createControls(
  pi,
  { calls, createWidget, showSettings, cancelTranslations, scope = createScope() } = {},
) {
  let stored;
  try {
    stored = loadConfig(undefined, "pi").keys;
  } catch {
    // session_start reports the unreadable file. Leave defaults usable after the user fixes it.
  }
  const { keys, labels, problems } = shortcuts(stored);
  const HELP = help(labels);
  const hint = CONTROLS.map(({ command }) => labels[command])
    .filter(Boolean)
    .join("  ");
  let widget, activeContext, widgetOwner, panel;
  let closed = false;
  const capture = scope.capture;
  const current = (ctx, owner) => !closed && owner.current(ctx);
  // Only this extension writes STATE_TYPE. Replay the overrides once per branch; keep file defaults live.
  let branch, refreshed;
  const getConfig = (ctx) => {
    const config = loadConfig(undefined, "pi");
    const manager = ctx.sessionManager;
    if (branch?.manager !== manager) {
      const patch = {};
      for (const e of manager.getBranch?.() || []) {
        if (e.type !== "custom" || e.customType !== STATE_TYPE) continue;
        try {
          const saved = statePatch(e.data);
          validateConfig(saved);
          Object.assign(patch, saved);
        } catch {
          /* Skip an invalid persisted patch as a whole. */
        }
      }
      branch = { manager, patch };
    }
    Object.assign(config, branch.patch);
    if (inputLocked()) config.enabled = false;
    return config;
  };
  const snapshot = (ctx, config = getConfig(ctx)) => ({
    config,
    translator: translatorStatus(ctx, config, calls.thinkingLevel),
    locked: inputLocked(),
  });
  const summary = (ctx, settings) => {
    const { config, translator, locked } = snapshot(ctx, settings);
    return [
      featureSummary(config, locked) + (locked ? ` · ${LOCKED}` : ""),
      `Model: ${displayText(translator.selected)} → ${displayText(translator.actual)}`,
      `Thinking: requested ${translator.requested} · effective ${translator.effective} (${translator.reason})`,
      `/translator changes them${labels.cancel ? ` · ${labels.cancel} cancels translations` : ""}`,
    ].join("\n");
  };
  const notify = (ctx, text, level = "info") => {
    try {
      if (ctx.hasUI) ctx.ui.notify(text, level);
      else process.stderr.write(text + "\n");
    } catch {
      /* A removed UI must not reject a click or command. */
    }
  };
  const status = (ctx, config) => {
    if (closed) return;
    activeContext = ctx;
    if (!ctx.hasUI) return;
    config ??= getConfig(ctx);
    refreshed = { ctx, config };
    if (panel) {
      panel.state = snapshot(ctx, config);
      panel.redraw?.();
    }
    widget?.update(config, inputLocked());
    ctx.ui.setStatus(STATE_TYPE, widget ? undefined : featureSummary(config, inputLocked()));
  };
  const refresh = (ctx, report = false) => {
    refreshed = undefined;
    try {
      status(ctx);
    } catch (error) {
      try {
        if (panel) {
          panel.state = undefined;
          panel.redraw?.();
        }
        widget?.update(undefined);
        if (ctx.hasUI) ctx.ui.setStatus(STATE_TYPE, widget ? undefined : `${TOOL} controls unavailable; check config`);
      } catch {
        /* Input/output handlers retain their own failure boundaries. */
      }
      if (report) notify(ctx, error.message, "warning");
    }
  };
  const apply = (patch, ctx, owner, config) => {
    if (!current(ctx, owner)) return;
    patch = statePatch(patch);
    if (Object.hasOwn(patch, "enabled") && inputLocked()) throw new Error(LOCKED);
    const next = validateConfig({ ...config, ...patch });
    if (Object.hasOwn(patch, "model") && next.model && !ctx.modelRegistry.find(next.provider, next.model)) {
      throw new Error(`Unknown translation model: ${displayText(next.provider)}/${displayText(next.model)}`);
    }
    if (!current(ctx, owner)) return;
    pi.appendEntry(STATE_TYPE, patch);
    Object.assign(branch.patch, patch);
    status(ctx, next);
    return next;
  };
  const change = (field, value, ctx, owner, announce = false) => {
    if (!current(ctx, owner)) return;
    try {
      const config = getConfig(ctx);
      let patch;
      if (field === "model") {
        const slash = value.indexOf("/");
        if (value === "follow") patch = { provider: null, model: null };
        else if (slash > 0 && slash < value.length - 1)
          patch = { provider: value.slice(0, slash), model: value.slice(slash + 1) };
        else throw new Error("Use model follow or provider/model-id");
      } else if (field === "thinkingLevel") patch = { thinkingLevel: value };
      else if (CONTROLS.some((control) => control.field === field))
        patch = { [field]: modeValue(value, config[field]) };
      else throw new Error("Unknown translation setting");
      const next = apply(patch, ctx, owner, config);
      if (next && announce) notify(ctx, summary(ctx, next));
    } catch (error) {
      if (!current(ctx, owner)) return;
      refresh(ctx);
      notify(ctx, error.message, "warning");
    }
  };
  const closePanel = () => {
    panel?.controller.abort();
    panel = undefined;
  };
  scope.onLeave(closePanel);
  const openPanel = async (ctx) => {
    closePanel();
    const owner = capture(ctx);
    if (!current(ctx, owner)) return;
    const interaction = (panel = { controller: new AbortController(), state: snapshot(ctx) });
    const valid = () => panel === interaction && current(ctx, owner);
    try {
      await showSettings(ctx, {
        signal: interaction.controller.signal,
        onMount: (redraw) => {
          interaction.redraw = redraw;
        },
        getState: () => (valid() ? interaction.state : undefined),
        getModels: () => {
          if (!valid()) return [];
          const models = ctx.modelRegistry.getAvailable();
          const pinned = interaction.state?.config.model && interaction.state.translator.model;
          if (pinned && !models.some((m) => m.provider === pinned.provider && m.id === pinned.id))
            return [...models, pinned];
          return models;
        },
        thinkingLevel: calls.thinkingLevel,
        onChange: (field, value) => {
          if (valid()) change(field, value, ctx, owner);
        },
        keys,
        onShortcut: (name) => {
          if (!valid()) return;
          const control = CONTROLS.find((item) => item.command === name);
          if (control) change(control.field, "toggle", ctx, owner);
          else if (name === "cancel") cancelTranslations(ctx);
        },
      });
    } finally {
      if (panel === interaction) closePanel();
    }
  };
  pi.registerCommand(COMMAND, {
    description: `${TOOL} settings: Input, Instruction, Output, model and thinking`,
    handler: async (arg, ctx) => {
      let owner;
      try {
        owner = capture(ctx);
        if (!current(ctx, owner)) return;
        const parts = arg.trim().split(/\s+/).filter(Boolean);
        if (!parts.length) {
          if (ctx.mode === "tui" && ctx.hasUI && showSettings) await openPanel(ctx);
          else notify(ctx, summary(ctx) + "\n\n" + HELP);
          return;
        }
        const [command, value] = parts;
        if (parts.length === 1 && command === "help") return notify(ctx, HELP);
        if (parts.length === 1 && command === "status") return notify(ctx, summary(ctx));
        if (parts.length === 1 && command === "usage") return notify(ctx, usageSummary(ctx));
        const control = CONTROLS.find((item) => item.command === command);
        const field =
          control?.field ?? (command === "model" ? "model" : command === "thinking" ? "thinkingLevel" : undefined);
        if (!field || parts.length > 2) throw new Error(HELP);
        if ((!control && value === undefined) || (control && value === "status")) return notify(ctx, summary(ctx));
        change(field, value ?? "toggle", ctx, owner, true);
      } catch (error) {
        if (owner && current(ctx, owner)) notify(ctx, error.message, "warning");
      }
    },
  });
  for (const control of CONTROLS) {
    const key = keys[control.command];
    if (!key) continue;
    pi.registerShortcut(key, {
      description: `Toggle ${TOOL} ${control.label}`,
      handler: async (ctx) => {
        try {
          change(control.field, "toggle", ctx, capture(ctx), true);
        } catch {
          /* Stale context. */
        }
      },
    });
  }
  if (keys.cancel)
    pi.registerShortcut(keys.cancel, {
      description: "Cancel pending input and output translations",
      handler: async (ctx) => cancelTranslations(ctx),
    });
  pi.on("session_start", (_e, ctx) => {
    if (ctx.mode === "tui" && problems.length) notify(ctx, problems.join("\n"), "warning");
    closed = false;
    branch = undefined;
    closePanel();
    widget?.dispose();
    widget = undefined;
    activeContext = ctx;
    const owner = (widgetOwner = {});
    const session = capture(ctx);
    if (ctx.mode === "tui" && ctx.hasUI && createWidget) {
      ctx.ui.setWidget(
        WIDGET_KEY,
        (tui, theme) => {
          const mounted = createWidget(tui, theme, {
            controls: CONTROLS,
            hint,
            onToggle: (field) => {
              if (widgetOwner !== owner || !activeContext) return;
              // The bar follows tree navigation; a panel instead closes on it.
              const live = capture(activeContext);
              if (current(activeContext, live)) change(field, "toggle", activeContext, live);
            },
          });
          if (widgetOwner === owner && current(ctx, session)) widget = mounted;
          else mounted.dispose();
          return mounted;
        },
        { placement: "belowEditor" },
      );
    }
    refresh(ctx, true);
  });
  pi.on("input", (_e, ctx) => {
    refresh(ctx);
  });
  pi.on("agent_end", (_e, ctx) => {
    refresh(ctx);
  });
  pi.on("model_select", (_e, ctx) => {
    refresh(ctx);
  });
  pi.on("session_before_tree", closePanel);
  pi.on("session_tree", (_e, ctx) => {
    branch = undefined;
    closePanel();
    refresh(ctx, true);
  });
  pi.on("session_shutdown", (_e, ctx) => {
    closed = true;
    branch = refreshed = undefined;
    closePanel();
    widgetOwner = undefined;
    activeContext = undefined;
    widget?.dispose();
    widget = undefined;
    try {
      if (ctx.hasUI) {
        if (ctx.mode === "tui" && createWidget) ctx.ui.setWidget(WIDGET_KEY, undefined);
        ctx.ui.setStatus(STATE_TYPE, undefined);
      }
    } catch {
      /* The session may already be invalidated. */
    }
  });
  // Pi passes a fresh context to each event, shared by the refresh and translation handlers.
  return { getConfig: (ctx) => (refreshed?.ctx === ctx ? refreshed.config : getConfig(ctx)), cancelKey: labels.cancel };
}
