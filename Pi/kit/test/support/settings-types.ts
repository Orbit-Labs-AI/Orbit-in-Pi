import { choice, toggle } from "../../src/settings/setting.ts";
import { SettingsStore, type SettingValues } from "../../src/settings/store.ts";
const about = { label: "", description: "", group: "" };
const options = { agentDir: "", identity: { product: "Sample", dataDir: "sample" } };
const schema = { "x.enabled": toggle(true, about), "x.mode": choice("auto", ["auto", "on"], about) };
const store = new SettingsStore(schema, options);
const enabled: SettingValues<typeof schema>["x.enabled"] | undefined = store.setting("x.enabled").parse("on");
void enabled;
// @ts-expect-error A toggle cannot produce text.
const wrong: string = store.setting("x.enabled").parse("on");
void wrong;
// @ts-expect-error A choice only formats its allowed values.
store.setting("x.mode").format(999);
// @ts-expect-error Mixed schemas must not silently lose a key.
new SettingsStore({ ...schema, flat: toggle(true, about) }, options);
// @ts-expect-error Even when another setting admits "on", a toggle does not.
store.set("x.enabled", "on");
