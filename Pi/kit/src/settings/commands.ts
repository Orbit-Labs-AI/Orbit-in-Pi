import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { output, UsageError, type Candidate, type Say, type Subcommand } from "../command/hub.ts";
import { lazy } from "../lazy.ts";
import { slash, type PackageIdentity } from "../package.ts";
import { errorMessage } from "../text.ts";
import type { KeyOf, SettingsSchema, SettingsStore } from "./store.ts";

interface SettingsCommandOptions {
  readonly identity: PackageIdentity;
  readonly say?: Say;
}

const ALL = "all";
const panel = lazy(() => import("./panel.ts"), "tui");

/** `settings`, `set` and `reset` for a store; whoever needs to act on a change subscribes to the store. */
export function settingsCommands<S extends SettingsSchema>(
  store: SettingsStore<S>,
  options: SettingsCommandOptions,
): Subcommand[] {
  const { identity } = options;
  const say = output(options.say);
  const keys = (): Candidate[] => store.keys.map((key) => ({ word: key, about: store.setting(key).text.label }));

  const known = (key: string): KeyOf<S> => {
    if (store.has(key)) return key;
    throw new UsageError(`${key ? `Unknown setting "${key}".` : "Which setting?"} Settings: ${store.keys.join(", ")}`);
  };

  const change = (key: KeyOf<S>, input: string): string => {
    const setting = store.setting(key);
    if (!store.setInput(key, input.trim())) throw new UsageError(`${key} takes ${setting.allowed}.`);
    return `${key} = ${store.shown(key)}${setting.text.reload ? " · applies after /reload" : ""}`;
  };

  const list = (): string =>
    [
      ...store.keys.map((key) => `${key} = ${store.shown(key)}`),
      `Change a value with ${slash(identity, "set")} <key> <value>.`,
    ].join("\n");

  const open = async (ctx: ExtensionCommandContext): Promise<void> => {
    if (ctx.mode !== "tui") {
      say(ctx, list());
      return;
    }
    const { showSettingsPanel } = await panel();
    await showSettingsPanel({
      ui: ctx.ui,
      store,
      title: `${identity.product} settings`,
      setCommand: slash(identity, "set"),
      change: (key, input) => {
        // Pi calls this while it handles a key, where an error would end Pi.
        try {
          const message = change(key, input);
          if (store.setting(key).text.reload) say(ctx, message);
        } catch (error) {
          say(ctx, errorMessage(error), "error");
        }
      },
    });
  };

  return [
    { name: "settings", about: "Every setting in Pi's settings list", run: (_input, ctx) => open(ctx) },
    {
      name: "set",
      takes: "<key> <value>",
      about: "Change a setting",
      complete: ([key, ...more]) => {
        if (key === undefined) return keys();
        return !more.length && store.has(key) ? store.setting(key).choices?.map((word) => ({ word })) : undefined;
      },
      run: ({ text }, ctx) => {
        const [, key = "", value = ""] = /^(\S*)\s*([\s\S]*)$/.exec(text) ?? [];
        if (!value.trim()) throw new UsageError(`Usage: ${slash(identity, "set")} <key> <value>.`);
        say(ctx, change(known(key), value));
      },
    },
    {
      name: "reset",
      takes: `<key> | ${ALL}`,
      about: "Restore the default of one setting or of all",
      complete: (words) => (words.length ? undefined : [...keys(), { word: ALL, about: "Every setting" }]),
      run: ({ words }, ctx) => {
        if (words.length !== 1) throw new UsageError(`Usage: ${slash(identity, "reset")} <key> | all.`);
        const [key = ""] = words;
        if (key === ALL) {
          store.reset();
          say(
            ctx,
            `Every ${identity.product} setting is back to its default. Those read at start apply after /reload.`,
          );
          return;
        }
        store.reset(known(key));
        say(ctx, `${key} = ${store.shown(known(key))}`);
      },
    },
  ];
}
