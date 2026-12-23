import { FEATURES, LOCKED, THINKING_LEVELS, TOOL } from "../shared/features.mjs";
import { displayText } from "../shared/preview.mjs";

export function createSettingsPanel(
  tui,
  theme,
  keybindings,
  { getState, getModels, onChange, onClose, shortcutKeys, onShortcut },
  { SettingsList, SelectList, Input, decodeKittyPrintable, fuzzyFilter, matchesKey, truncateToWidth },
) {
  let disposed = false,
    focused = false,
    search,
    help = false;
  let requestedThinking, effectiveThinking;
  const listTop = 2,
    maxWidth = 80;
  const settingsTheme = {
    label: (text, selected) => theme.fg(selected ? "accent" : "text", text),
    value(text, selected) {
      if (["on", "off", "LOCKED"].includes(text)) {
        const color = text === "LOCKED" ? "warning" : text === "on" ? "success" : "dim";
        return theme.fg(color, `[ ${text.toUpperCase().padEnd(3)} ]`);
      }
      const value = theme.fg(selected ? "accent" : "muted", text);
      // Decorate only the display; native cycling still uses the raw level.
      return text === requestedThinking && effectiveThinking !== requestedThinking
        ? value + theme.fg("warning", ` → ${effectiveThinking}`)
        : value;
    },
    description: (text) => theme.fg("dim", text),
    cursor: theme.fg("accent", "› "),
    hint: () => theme.fg("dim", `  ↑↓ move · Enter/Space change · ? ${help ? "less" : "help"} · Esc close`),
  };
  const selectTheme = {
    selectedPrefix: (text) => theme.fg("accent", text),
    selectedText: (text) => theme.fg("accent", text),
    description: (text) => theme.fg("muted", text),
    scrollInfo: (text) => theme.fg("dim", text),
    noMatch: (text) => theme.fg("warning", text.replace("commands", "models")),
  };
  const modelPicker = (_current, done) => {
    const state = getState();
    const selected = state?.config.model ? `${state.config.provider}/${state.config.model}` : "follow";
    const models = getModels().toSorted((a, b) => `${a.provider}/${a.id}`.localeCompare(`${b.provider}/${b.id}`));
    const items = [
      { value: "follow", label: "Follow session", description: "Use the current session model" },
      ...models.map((model) => ({
        value: `${model.provider}/${model.id}`,
        label: displayText(`${model.provider}/${model.id}`),
        description: displayText(model.name || (model.reasoning ? "Reasoning model" : "Non-reasoning model")),
      })),
    ];
    const input = (search = new Input({ placeholder: "Search provider or model…" }));
    input.focused = focused;
    const finish = (value) => {
      search = undefined;
      done(value);
    };
    const makeList = (choices) => {
      const component = new SelectList(choices, 8, selectTheme);
      component.onSelect = (item) => finish(item.value);
      component.onCancel = () => finish();
      return component;
    };
    let list = makeList(items);
    list.setSelectedIndex(
      Math.max(
        0,
        items.findIndex((item) => item.value === selected),
      ),
    );
    return {
      render(width) {
        return [
          ...input.render(width),
          "",
          ...list.render(width),
          "",
          theme.fg("dim", "↑↓ select · Enter apply · Esc back"),
        ];
      },
      invalidate() {
        input.invalidate();
        list.invalidate();
      },
      handleInput(data) {
        if (
          ["up", "down", "pageUp", "pageDown", "confirm", "cancel"].some((action) =>
            keybindings.matches(data, `tui.select.${action}`),
          )
        ) {
          list.handleInput(data);
        } else {
          const query = input.getValue();
          input.handleInput(data);
          if (input.getValue() !== query) {
            list = makeList(fuzzyFilter(items, input.getValue(), (item) => `${item.label} ${item.description}`));
          }
        }
      },
      handleMouse(event) {
        if (event.y === 0) return input.handleMouse(event);
        if (event.y >= 2) return list.handleMouse({ ...event, y: event.y - 2 });
      },
    };
  };
  const items = [
    ...FEATURES.map(({ field, label }) => ({ id: field, label, currentValue: "", values: ["on", "off"] })),
    { id: "model", label: "Model", currentValue: "", submenu: modelPicker },
    { id: "thinkingLevel", label: "Thinking", currentValue: "", values: [...THINKING_LEVELS] },
  ];
  const list = new SettingsList(
    items,
    items.length,
    settingsTheme,
    (field, value) => {
      if (!disposed && getState()) onChange(field, value);
    },
    () => {
      if (!disposed) onClose();
    },
  );
  const sync = () => {
    const state = getState();
    if (!state) return;
    const { config, locked, translator } = state;
    for (const { field } of FEATURES) list.updateValue(field, config[field] ? "on" : "off");
    items[0].values = locked ? [] : ["on", "off"];
    if (locked) list.updateValue("enabled", "LOCKED");
    const model =
      translator.actual === "unavailable"
        ? `${translator.selected} · unavailable`
        : config.model
          ? translator.selected
          : `${translator.selected} · ${translator.actual}`;
    list.updateValue("model", displayText(model));
    list.updateValue("thinkingLevel", config.thinkingLevel);
    requestedThinking = translator.requested;
    effectiveThinking = translator.effective;
    for (const item of items) {
      item.description = undefined;
      if (!help) continue;
      if (item.id === "model") {
        item.description = `Model: ${displayText(translator.actual)}. Translator only; main model and thinking stay unchanged.`;
      } else if (item.id === "thinkingLevel") {
        item.description = `Thinking: requested ${translator.requested} · effective ${translator.effective} (${translator.reason}).`;
      } else {
        item.description = FEATURES.find(({ field }) => field === item.id).description;
        if (item.id === "enabled" && locked) item.description = `${LOCKED} ${item.description}`;
        item.description += " Ctrl+Alt+C cancels pending translations.";
      }
    }
    return state;
  };
  return {
    get focused() {
      return focused;
    },
    set focused(value) {
      focused = value;
      if (search) search.focused = value;
    },
    update() {
      if (!disposed) tui.requestRender();
    },
    invalidate() {
      settingsTheme.cursor = theme.fg("accent", "› ");
      list.invalidate();
    },
    dispose() {
      disposed = true;
      if (search) search.focused = false;
      search = undefined;
    },
    render(width) {
      if (disposed || width < 1) return [];
      let state;
      try {
        state = sync();
      } catch {
        /* A broken config must not break terminal rendering. */
      }
      if (!state) return [truncateToWidth(theme.fg("warning", `${TOOL} settings unavailable · Esc to close`), width)];
      const panelWidth = Math.min(width, maxWidth);
      const lines = [
        theme.fg("accent", TOOL) + theme.fg("dim", search ? " · Model" : " · this branch"),
        "",
        ...list.render(Math.max(5, panelWidth)),
      ];
      return lines.map((line) => truncateToWidth(line, panelWidth));
    },
    handleInput(data) {
      if (disposed) return;
      try {
        const shortcut = shortcutKeys.find((key) => matchesKey(data, key));
        if (shortcut) onShortcut(shortcut);
        else if (!search && (matchesKey(data, "?") || decodeKittyPrintable(data) === "?")) help = !help;
        else if (sync()) list.handleInput(data);
        else if (keybindings.matches(data, "tui.select.cancel")) onClose();
      } catch {
        if (keybindings.matches(data, "tui.select.cancel")) onClose();
      }
      tui.requestRender();
    },
    handleMouse(event) {
      if (disposed || event.y < listTop || event.x >= maxWidth) return;
      try {
        if (sync()) return list.handleMouse({ ...event, y: event.y - listTop, width: Math.min(event.width, maxWidth) });
      } catch {
        /* A stale or broken configuration must not reject terminal input. */
      } finally {
        tui.requestRender();
      }
    },
  };
}
