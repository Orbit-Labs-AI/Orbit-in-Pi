import { getSettingsListTheme, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { SettingsList, type SettingItem } from "@earendil-works/pi-tui";
import { plainLine } from "../text.ts";
import type { KeyOf, SettingsSchema, SettingsStore } from "./store.ts";

/** Rows of the terminal the title, the description and the input field keep. */
const RESERVED_ROWS = 8;

interface PanelOptions<S extends SettingsSchema> {
  readonly ui: ExtensionUIContext;
  readonly store: SettingsStore<S>;
  readonly title: string;
  /** How a setting without choices is set, such as `/rich set`. */
  readonly setCommand: string;
  change(key: KeyOf<S>, input: string): void;
}

function items<S extends SettingsSchema>({ store, setCommand }: PanelOptions<S>): SettingItem[] {
  return store.keys.map((key) => {
    const { text, choices } = store.setting(key);
    const typed = choices ? "" : ` Set it with ${setCommand} ${key} <value>.`;
    return {
      id: key,
      label: `${text.group} · ${text.label}`,
      description: `${key} · ${text.description}${typed}${text.reload ? " Applies after /reload." : ""}`,
      currentValue: plainLine(store.shown(key)),
      ...(choices ? { values: [...choices] } : {}),
    };
  });
}

/** Pi's own settings list: Enter cycles a value, / searches, Esc closes. */
export async function showSettingsPanel<S extends SettingsSchema>(options: PanelOptions<S>): Promise<void> {
  const { ui, store, title, change } = options;
  await ui.custom<void>((screen, theme, _keys, done) => {
    const entries = items(options);
    const rows = Math.max(5, Math.min(entries.length, (screen.terminal?.rows ?? 30) - RESERVED_ROWS));
    const list = new SettingsList(
      entries,
      rows,
      getSettingsListTheme(),
      (id, input) => {
        if (store.has(id)) change(id, input);
        // All of them: the change was applied to the file, where another Pi may have changed others.
        for (const key of store.keys) list.updateValue(key, plainLine(store.shown(key)));
        screen.requestRender();
      },
      () => done(undefined),
      { enableSearch: true },
    );
    return {
      capturesViewportInput: list.capturesViewportInput,
      render: (width: number) => [theme.fg("accent", theme.bold(title)), ...list.render(width)],
      invalidate: () => list.invalidate(),
      handleInput: (data: string) => {
        list.handleInput(data);
        screen.requestRender();
      },
    };
  });
}
