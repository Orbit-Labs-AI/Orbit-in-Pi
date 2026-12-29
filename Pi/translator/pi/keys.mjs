import { formatKey, isShortcut, platformKey } from "../src/kit/keys.ts";
import { plainLine } from "../src/kit/text.ts";

/** Option types characters in most macOS terminals, so the defaults there use Ctrl+Shift instead of Ctrl+Alt. */
export const KEYS = {
  input: { mac: "ctrl+shift+n", other: "ctrl+alt+t" },
  instruction: { mac: "ctrl+shift+l", other: "ctrl+alt+l" },
  output: { mac: "ctrl+shift+y", other: "ctrl+alt+y" },
  cancel: { mac: "ctrl+shift+k", other: "ctrl+alt+c" },
};

export function shortcuts(stored = {}) {
  const keys = Object.fromEntries(Object.entries(KEYS).map(([name, byPlatform]) => [name, platformKey(byPlatform)]));
  const problems = [];
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    problems.push("keys must be an object.");
  } else
    for (const [name, value] of Object.entries(stored)) {
      const key = typeof value === "string" ? value.trim().toLowerCase() : "";
      if (!Object.hasOwn(KEYS, name))
        problems.push(`keys.${plainLine(name)} is unknown; choose ${Object.keys(KEYS).join(", ")}.`);
      else if (key === "none") keys[name] = undefined;
      else if (isShortcut(key) && new Set(key.split("+")).size === key.split("+").length) keys[name] = key;
      else problems.push(`keys.${name} takes a shortcut such as ctrl+shift+j, or none.`);
    }
  const used = new Map();
  const labels = {};
  for (const [name, key] of Object.entries(keys)) {
    if (!key) continue;
    const label = formatKey(key);
    if (used.has(label)) {
      problems.push(`keys.${name} disabled: ${label} is already assigned to keys.${used.get(label)}.`);
      keys[name] = undefined;
    } else {
      used.set(label, name);
      labels[name] = label;
    }
  }
  return { keys, labels, problems };
}
