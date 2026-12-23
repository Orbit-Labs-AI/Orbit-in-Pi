/** Option types characters in most macOS terminals, so the defaults there use Ctrl+Shift instead of Ctrl+Alt. */
export interface PlatformKeys {
  readonly mac: string;
  readonly other: string;
}

export function platformKey(keys: PlatformKeys, platform: string = process.platform): string {
  return platform === "darwin" ? keys.mac : keys.other;
}

const MODIFIERS = ["ctrl", "alt", "shift", "super"] as const;
const MAC_MODIFIERS = { ctrl: "⌃", alt: "⌥", shift: "⇧", super: "⌘" } as const;
const PC_MODIFIERS = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", super: "Super" } as const;
const MAC_NAMES: Readonly<Record<string, string>> = {
  enter: "↩",
  return: "↩",
  tab: "⇥",
  escape: "⎋",
  esc: "⎋",
  backspace: "⌫",
  delete: "⌦",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  home: "↖",
  end: "↘",
  pageup: "⇞",
  pagedown: "⇟",
};
const PC_NAMES: Readonly<Record<string, string>> = {
  return: "Enter",
  escape: "Esc",
  pageup: "PageUp",
  pagedown: "PageDown",
};
const NAMED = "enter|tab|space|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right";
const SHORTCUT = new RegExp(`^(?:(?:ctrl|alt|shift|super)\\+){1,3}(?:[a-z0-9]|f(?:[1-9]|1[0-2])|${NAMED})$`);

export function isShortcut(key: string): boolean {
  return SHORTCUT.test(key);
}

/** `ctrl+shift+v` as each platform writes it: `⌃⇧V` or `Ctrl+Shift+V`. */
export function formatKey(key: string, platform: string = process.platform): string {
  const parts = key.trim().toLowerCase().split("+").filter(Boolean);
  const name = parts.pop();
  if (!name) return "";
  const mac = platform === "darwin";
  const held = MODIFIERS.filter((modifier) => parts.includes(modifier));
  const label = (mac ? MAC_NAMES : PC_NAMES)[name] ?? `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  if (mac) return held.map((modifier) => MAC_MODIFIERS[modifier]).join("") + label;
  const labels = held.map((modifier) =>
    modifier === "super" && platform === "win32" ? "Win" : PC_MODIFIERS[modifier],
  );
  return [...labels, label].join("+");
}
