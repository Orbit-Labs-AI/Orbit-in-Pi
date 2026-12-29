import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { cellWidth, pad } from "../layout/cells.ts";
import { fields } from "../layout/columns.ts";
import { List } from "../layout/list.ts";
import type { Panel } from "../layout/panel.ts";
import { Reader, type Reading } from "../layout/reader.ts";
import { showPanel } from "../layout/show.ts";
import { errorMessage } from "../text.ts";
import type { KeyOf, SettingsSchema, SettingsStore } from "./store.ts";

interface PanelOptions<S extends SettingsSchema> {
  readonly ui: Pick<ExtensionUIContext, "custom" | "setEditorText" | "theme">;
  readonly store: SettingsStore<S>;
  readonly title: string;
  readonly setCommand: string;
  /** What it throws, such as why the file can't be written, is shown in the panel. */
  change(key: KeyOf<S>, input: string): void;
}

type SettingsPanel = Panel<string>;

function describe<S extends SettingsSchema>(store: SettingsStore<S>, key: KeyOf<S>): string {
  const { description, reload } = store.setting(key).text;
  return `${description}${reload ? " Applies after /reload." : ""}`;
}

function reading<S extends SettingsSchema>(store: SettingsStore<S>, key: KeyOf<S>): Reading {
  const setting = store.setting(key);
  const facts = [
    ["Value", store.shown(key)],
    ["Takes", setting.allowed],
    ["Default", setting.format(setting.fallback)],
    ["Group", setting.text.group],
    ["Key", key],
  ] as const;
  return {
    title: setting.text.label,
    body: [describe(store, key), "", (width, look) => fields(facts, width, look)],
    actions: [],
  };
}

/** The group goes before any label is cut. All names are as wide as the widest, so that a search moves no value. */
function names<S extends SettingsSchema>(store: SettingsStore<S>) {
  const label = (key: KeyOf<S>): string => store.setting(key).text.label;
  const full = (key: KeyOf<S>): string => `${store.setting(key).text.group} · ${label(key)}`;
  const widest = (name: (key: KeyOf<S>) => string): number =>
    Math.max(...store.keys.map((key) => cellWidth(name(key))));
  const needed = widest(full);
  // A search asks for no width.
  const cell = (key: KeyOf<S>, width: number): string =>
    width && width < needed ? label(key) : pad(full(key), needed);
  return { min: widest(label), cell };
}

function changing<S extends SettingsSchema>(panel: SettingsPanel, { store, setCommand, change }: PanelOptions<S>) {
  const set = (key: KeyOf<S>, input: string): void => {
    try {
      change(key, input);
    } catch (error) {
      panel.open(new Reader(() => ({ title: "Not changed", body: errorMessage(error) })));
    }
  };
  const pick = (key: KeyOf<S>, choices: readonly string[]): void => {
    const list = new List<string>(panel, {
      title: store.setting(key).text.label,
      items: () => choices,
      id: (value) => value,
      columns: [
        { head: "", min: 8, cell: (value) => value },
        { head: "", cell: (value) => (value === store.shown(key) ? "now" : "") },
      ],
      empty: "",
      choose: { label: "choose", run: (value) => (panel.back(), set(key, value)) },
    });
    list.select(store.shown(key));
    panel.open(list);
  };
  return (key: KeyOf<S>): void => {
    const { choices } = store.setting(key);
    if (!choices) panel.close(`${setCommand} ${key} ${store.get(key)}`);
    else if (choices.length > 2) pick(key, choices);
    else set(key, choices.find((value) => value !== store.shown(key)) ?? "");
  };
}

export async function showSettingsPanel<S extends SettingsSchema>(options: PanelOptions<S>): Promise<void> {
  const { ui, store, title } = options;
  const command = await showPanel<string>(ui, (panel) => {
    const list: List<KeyOf<S>> = new List<KeyOf<S>>(panel, {
      title,
      items: () => store.keys,
      id: (key) => key,
      columns: [
        { head: "", ...names(store) },
        { head: "", min: 8, cell: (key) => store.shown(key), paint: (value) => ui.theme.fg("accent", value) },
      ],
      empty: "There is nothing to set.",
      find: true,
      note: (key) => describe(store, key),
      detail: (key) => reading(store, key),
      actions: (key) => (key ? [{ key: "right", label: "about", run: () => list.open(key) }] : []),
      choose: { label: "change", run: changing(panel, options) },
    });
    return list;
  });
  if (command) ui.setEditorText(command);
}
