import { FEATURES, LOCKED, THINKING_LEVELS, TOOL } from "../shared/features.mjs";
import { List } from "../src/kit/layout/list.ts";

const modelId = (model) => (model ? `${model.provider}/${model.id}` : "follow");
const actual = (requested, effective) => (requested === effective ? requested : `${requested} → ${effective}`);
const names = { ...Object.fromEntries(FEATURES.map(({ id, label }) => [id, label])), cancel: "cancel" };

// Pi parses modifiers in this order, independently of their order in the config.
function parsed(key) {
  const parts = key.split("+"),
    name = parts.pop();
  return [...["shift", "ctrl", "alt", "super"].filter((part) => parts.includes(part)), name].join("+");
}

function rows(state) {
  if (!state) return [];
  const { config, locked, translator: t } = state;
  return [
    ...FEATURES.map(({ label, field, description }) => {
      const disabled = locked && field === "enabled";
      return {
        label,
        field,
        value: disabled ? "LOCKED" : config[field] ? "ON" : "OFF",
        note: disabled ? LOCKED : description,
        disabled,
      };
    }),
    {
      label: "Model",
      field: "model",
      value: config.model ? t.selected + (t.model ? "" : " · unavailable") : `Follow session · ${t.actual}`,
      note: "Choose a model for translations on this branch. The main model stays the same.",
    },
    {
      label: "Thinking",
      field: "thinkingLevel",
      value: actual(t.requested, t.effective),
      note: `Requested ${t.requested} · effective ${t.effective} (${t.reason}).`,
    },
  ];
}

export function showSettings(ctx, options, showPanel) {
  const { getState, getModels, onChange, thinkingLevel, signal } = options;
  const shortcuts = Object.entries(options.keys)
    .filter(([, key]) => key)
    .map(([name, key]) => ({
      key: parsed(key),
      label: names[name],
      rank: 6,
      run: () => options.onShortcut(name),
    }));
  const paint = (text) => ctx.ui.theme.fg("accent", text);
  return showPanel(
    ctx.ui,
    (panel) => {
      options.onMount(() => panel.redraw());
      const pick = (field, selected, choices) => {
        const list = new List(panel, {
          ...choices,
          empty: "No choices available.",
          actions: () => shortcuts,
          choose: {
            label: "choose",
            run: (item) => {
              panel.back();
              onChange(field, choices.id(item));
            },
          },
        });
        list.select(selected);
        panel.open(list);
      };
      const change = ({ field, disabled }) => {
        const state = getState();
        if (!state || disabled) return;
        const { config, translator: t } = state;
        if (field === "model") {
          const models = [null, ...getModels().toSorted((a, b) => modelId(a).localeCompare(modelId(b)))];
          pick(field, config.model ? t.selected : "follow", {
            title: "Translation model",
            items: () => models,
            id: modelId,
            find: true,
            columns: [
              { head: "Model", min: 14, lines: 3, cell: (m) => m?.id ?? "Follow session", paint },
              { head: "Provider", min: 10, lines: 2, cell: (m) => m?.provider ?? ctx.model?.provider ?? "" },
              {
                head: "Thinking",
                rank: 2,
                cell: (m) => (m || ctx.model ? thinkingLevel(m ?? ctx.model, t.requested) : "unavailable"),
              },
              { head: "Name", rank: 3, min: 10, cell: (m) => (m ? (m.name ?? "") : (ctx.model?.id ?? "unavailable")) },
            ],
          });
        } else if (field === "thinkingLevel") {
          pick(field, t.requested, {
            title: "Translation thinking",
            items: () => THINKING_LEVELS,
            id: (level) => level,
            columns: [
              { head: "Request", min: 6, cell: (level) => level, paint },
              { head: "Effective", cell: (level) => (t.model ? thinkingLevel(t.model, level) : "unavailable") },
            ],
          });
        } else onChange(field, "toggle");
      };
      const settings = new List(panel, {
        title: `${TOOL} · this branch`,
        items: () => rows(getState()),
        id: (row) => row.field,
        columns: [
          { head: "", min: 11, cell: (row) => row.label },
          { head: "", min: 12, lines: 3, cell: (row) => row.value, paint },
        ],
        empty: "Settings unavailable. Check the config file.",
        note: (row) => row.note,
        detail: (row) => ({ title: row.label, body: [row.value, "", row.note], actions: shortcuts }),
        actions: (row) =>
          row ? [{ key: "?", label: "about", run: () => settings.open(row.field) }, ...shortcuts] : [],
        choose: { label: "change", run: change },
      });
      return settings;
    },
    { signal },
  );
}
