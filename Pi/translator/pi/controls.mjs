import { inputLocked, loadConfig, validateConfig } from "../shared/core.mjs";
import { COMMAND, FEATURES, featureSummary, LOCKED, modeValue, THINKING_LEVELS, TOOL } from "../shared/features.mjs";
import { displayText } from "../shared/preview.mjs";
import { translationModel, translationReasoning } from "./model.mjs";

export const STATE_TYPE = "translation-mode";
const KEYS = { input: "ctrl+alt+t", instruction: "ctrl+alt+l", output: "ctrl+alt+y" };
export const CONTROLS = FEATURES.map(({ id, field, label, description }) => ({
  command: id,
  key: KEYS[id],
  field,
  label,
  description,
}));
export const WIDGET_KEY = "translation-controls";
const PATCH_FIELDS = [...CONTROLS.map(({ field }) => field), "provider", "model", "thinkingLevel"];
const HELP = [
  "/translator — open Translator settings (TUI)",
  "/translator status|help",
  "/translator usage — auxiliary translation usage (separate from Pi totals)",
  "/translator input|instruction|output [on|off|toggle|status]",
  "/translator model [follow|provider/model-id]",
  `/translator thinking [${THINKING_LEVELS.join("|")}]`,
  "Ctrl+Alt+T/L/Y toggle Input/Instruction/Output; Ctrl+Alt+C cancels pending input and output translations.",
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

export function translatorStatus(ctx, config) {
  const selected = config.model ? `${config.provider}/${config.model}` : "Follow session";
  let model;
  try {
    model = translationModel(ctx, config);
  } catch {
    /* Report an unavailable pin, never silently follow. */
  }
  const actual = model ? `${model.provider}/${model.id}` : "unavailable";
  const effective = model ? (translationReasoning(model, config.thinkingLevel) ?? "off") : "unavailable";
  const reason = !model
    ? "model unavailable"
    : !model.reasoning
      ? "non-reasoning model"
      : effective !== config.thinkingLevel
        ? "clamped to model support"
        : "supported";
  return { selected, actual, effective, reason, requested: config.thinkingLevel };
}

export function createControls(pi, { createWidget, createPanel, cancelTranslations, getUsage } = {}) {
  let widget, activeContext, widgetOwner, panel;
  let epoch = 0,
    closed = false;
  const capture = (ctx) => ({ epoch, manager: ctx.sessionManager, id: ctx.sessionManager.getSessionId?.() });
  const current = (ctx, owner) => {
    try {
      return (
        !closed &&
        owner.epoch === epoch &&
        ctx.sessionManager === owner.manager &&
        ctx.sessionManager.getSessionId?.() === owner.id
      );
    } catch {
      return false;
    }
  };
  const getConfig = (ctx) => {
    let config = loadConfig(undefined, "pi");
    for (const e of ctx.sessionManager.getBranch?.() || []) {
      if (e.type !== "custom" || e.customType !== STATE_TYPE) continue;
      try {
        config = validateConfig({ ...config, ...statePatch(e.data) });
      } catch {
        /* Ignore malformed persisted patches atomically; retain the last valid state. */
      }
    }
    if (inputLocked()) config.enabled = false;
    return config;
  };
  const snapshot = (ctx, config = getConfig(ctx)) => ({
    config,
    translator: translatorStatus(ctx, config),
    locked: inputLocked(),
  });
  const summary = (ctx) => {
    const { config, translator, locked } = snapshot(ctx);
    return [
      featureSummary(config, locked) + (locked ? ` · ${LOCKED}` : ""),
      `Model: ${displayText(translator.selected)} → ${displayText(translator.actual)}`,
      `Thinking: requested ${translator.requested} · effective ${translator.effective} (${translator.reason})`,
      "/translator settings · Ctrl+Alt+C cancel translations",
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
  const status = (ctx) => {
    if (closed) return;
    activeContext = ctx;
    if (!ctx.hasUI) return;
    const config = getConfig(ctx);
    if (panel) {
      panel.state = snapshot(ctx, config);
      panel.component?.update();
    }
    widget?.update(config, inputLocked());
    ctx.ui.setStatus(STATE_TYPE, widget ? undefined : featureSummary(config, inputLocked()));
  };
  const refresh = (ctx, report = false) => {
    try {
      status(ctx);
    } catch (error) {
      try {
        if (panel) {
          panel.state = undefined;
          panel.component?.update();
        }
        widget?.update(undefined);
        if (ctx.hasUI) ctx.ui.setStatus(STATE_TYPE, widget ? undefined : `${TOOL} controls unavailable; check config`);
      } catch {
        /* Input/output handlers retain their own failure boundaries. */
      }
      if (report) notify(ctx, error.message, "warning");
    }
  };
  const apply = (patch, ctx, owner) => {
    if (!current(ctx, owner)) return false;
    const config = getConfig(ctx);
    patch = statePatch(patch);
    if (Object.hasOwn(patch, "enabled") && inputLocked()) throw new Error(LOCKED);
    const next = validateConfig({ ...config, ...patch });
    if (Object.hasOwn(patch, "model") && next.model && !ctx.modelRegistry.find(next.provider, next.model)) {
      throw new Error(`Unknown translation model: ${displayText(next.provider)}/${displayText(next.model)}`);
    }
    if (!current(ctx, owner)) return false;
    pi.appendEntry(STATE_TYPE, patch);
    status(ctx);
    return true;
  };
  const change = (field, value, ctx, owner, announce = false) => {
    if (!current(ctx, owner)) return;
    try {
      let patch;
      if (field === "model") {
        const slash = value.indexOf("/");
        if (value === "follow") patch = { provider: null, model: null };
        else if (slash > 0 && slash < value.length - 1)
          patch = { provider: value.slice(0, slash), model: value.slice(slash + 1) };
        else throw new Error("Use model follow or provider/model-id");
      } else if (field === "thinkingLevel") patch = { thinkingLevel: value };
      else if (CONTROLS.some((control) => control.field === field))
        patch = { [field]: modeValue(value, getConfig(ctx)[field]) };
      else throw new Error("Unknown translation setting");
      if (apply(patch, ctx, owner) && announce) notify(ctx, summary(ctx));
    } catch (error) {
      if (!current(ctx, owner)) return;
      refresh(ctx);
      notify(ctx, error.message, "warning");
    }
  };
  const closePanel = () => {
    const previous = panel;
    panel = undefined;
    try {
      previous?.component?.dispose();
    } catch {
      /* Already disposed. */
    }
    try {
      previous?.done?.();
    } catch {
      /* The host may have removed this interaction. */
    }
  };
  const openPanel = async (ctx) => {
    closePanel();
    const owner = capture(ctx);
    if (!current(ctx, owner)) return;
    // Cache the view at settings/lifecycle boundaries, not on streamed renders.
    const interaction = (panel = { state: snapshot(ctx) });
    try {
      await ctx.ui.custom((tui, theme, keybindings, done) => {
        interaction.done = () => done(undefined);
        const valid = () => panel === interaction && current(ctx, owner);
        interaction.component = createPanel(tui, theme, keybindings, {
          getState: () => (valid() ? interaction.state : undefined),
          getModels: () => {
            if (!valid()) return [];
            const models = ctx.modelRegistry.getAvailable();
            const config = getConfig(ctx);
            const pinned = config.model && ctx.modelRegistry.find(config.provider, config.model);
            if (pinned && !models.some((m) => m.provider === pinned.provider && m.id === pinned.id))
              return [...models, pinned];
            return models;
          },
          onChange: (field, value) => {
            if (valid()) change(field, value, ctx, owner);
          },
          shortcutKeys: [...CONTROLS.map((control) => control.key), "ctrl+alt+c"],
          onShortcut: (key) => {
            if (!valid()) return;
            const control = CONTROLS.find((item) => item.key === key);
            if (control) change(control.field, "toggle", ctx, owner);
            else if (key === "ctrl+alt+c") cancelTranslations?.(ctx);
          },
          onClose: () => {
            if (panel === interaction) closePanel();
          },
        });
        if (!valid()) {
          interaction.component.dispose();
          interaction.done();
        }
        return interaction.component;
      });
    } finally {
      if (panel === interaction) panel = undefined;
      interaction.component?.dispose();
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
          if (ctx.mode === "tui" && ctx.hasUI && createPanel) await openPanel(ctx);
          else notify(ctx, summary(ctx) + "\n\n" + HELP);
          return;
        }
        const [command, value] = parts;
        if (parts.length === 1 && command === "help") return notify(ctx, HELP);
        if (parts.length === 1 && command === "status") return notify(ctx, summary(ctx));
        if (parts.length === 1 && command === "usage" && getUsage) return notify(ctx, getUsage(ctx));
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
    pi.registerShortcut(control.key, {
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
  pi.on("session_start", (_e, ctx) => {
    epoch++;
    closed = false;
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
            onToggle: (field) => {
              if (widgetOwner !== owner || !activeContext) return;
              // The bar follows tree navigation; a panel instead closes on it.
              const live = { ...session, epoch };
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
  pi.on("session_before_tree", () => {
    epoch++;
    closePanel();
  });
  pi.on("session_tree", (_e, ctx) => {
    epoch++;
    closePanel();
    refresh(ctx, true);
  });
  pi.on("session_shutdown", (_e, ctx) => {
    closed = true;
    epoch++;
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
  return { getConfig };
}
