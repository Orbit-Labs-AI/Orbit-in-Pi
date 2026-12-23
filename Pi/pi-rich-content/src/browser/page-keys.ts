type KeyParser = Pick<
  typeof import("@earendil-works/pi-tui"),
  "parseKey" | "isKeyRelease" | "isKeyRepeat" | "decodeKittyPrintable"
>;

export type PageInput =
  | { kind: "text"; text: string }
  | {
      kind: "key";
      event: "down" | "repeat" | "up";
      key: string;
      code: string;
      keyCode: number;
      text?: string;
      modifiers: number;
      command?: string;
    };

const PASTE = /^\x1b\[200~([\s\S]*)\x1b\[201~$/;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
const MODIFIERS: Readonly<Record<string, number>> = { alt: 1, ctrl: 2, super: 4, shift: 8 };

const NAMED = new Map<string, readonly [key: string, code: string, keyCode: number, text?: string]>([
  ["enter", ["Enter", "Enter", 13, "\r"]],
  ["tab", ["Tab", "Tab", 9]],
  ["space", [" ", "Space", 32, " "]],
  ["backspace", ["Backspace", "Backspace", 8]],
  ["delete", ["Delete", "Delete", 46]],
  ["escape", ["Escape", "Escape", 27]],
  ["up", ["ArrowUp", "ArrowUp", 38]],
  ["down", ["ArrowDown", "ArrowDown", 40]],
  ["left", ["ArrowLeft", "ArrowLeft", 37]],
  ["right", ["ArrowRight", "ArrowRight", 39]],
  ["home", ["Home", "Home", 36]],
  ["end", ["End", "End", 35]],
  ["pageUp", ["PageUp", "PageUp", 33]],
  ["pageDown", ["PageDown", "PageDown", 34]],
  ["insert", ["Insert", "Insert", 45]],
  ...Array.from(
    { length: 12 },
    (_, index) => [`f${index + 1}`, [`F${index + 1}`, `F${index + 1}`, 112 + index]] as const,
  ),
]);
/** Punctuation on a US keyboard: the plain and the shifted character of each key. */
const PUNCTUATION = new Map(
  [
    ...([
      ["-_", "Minus", 189],
      ["=+", "Equal", 187],
      ["[{", "BracketLeft", 219],
      ["]}", "BracketRight", 221],
      ["\\|", "Backslash", 220],
      [";:", "Semicolon", 186],
      ["'\"", "Quote", 222],
      [",<", "Comma", 188],
      [".>", "Period", 190],
      ["/?", "Slash", 191],
      ["`~", "Backquote", 192],
    ] as const),
  ].flatMap(([characters, code, keyCode]) =>
    [...characters].map((character) => [character, { code, keyCode }] as const),
  ),
);
const SHIFTED_DIGITS = ")!@#$%^&*(";

/** Editing commands the system, not the page, gives these chords. */
const COMMANDS = new Map([
  ["ctrl+a", "selectAll"],
  ["super+a", "selectAll"],
  ["ctrl+z", "undo"],
  ["super+z", "undo"],
  ["ctrl+shift+z", "redo"],
  ["super+shift+z", "redo"],
  ["ctrl+y", "redo"],
  ["alt+left", "moveWordLeft"],
  ["alt+right", "moveWordRight"],
  ["alt+backspace", "deleteWordBackward"],
]);

function characterKey(character: string): { code: string; keyCode: number } {
  if (/^[a-z]$/i.test(character))
    return { code: `Key${character.toUpperCase()}`, keyCode: character.toUpperCase().charCodeAt(0) };
  const digit = /^\d$/.test(character) ? Number(character) : SHIFTED_DIGITS.indexOf(character);
  if (digit >= 0) return { code: `Digit${digit}`, keyCode: 48 + digit };
  return PUNCTUATION.get(character) ?? { code: "", keyCode: 0 };
}

/** The character a key types without Ctrl, Alt or Super; undefined for every other key. */
function printable(keys: KeyParser, data: string, shift: boolean): string | undefined {
  const typed = keys.decodeKittyPrintable(data) ?? (CONTROL.test(data) ? undefined : data);
  return typed !== undefined && shift && /^[a-z]$/.test(typed) ? typed.toUpperCase() : typed;
}

export function pageInput(keys: KeyParser, data: string): PageInput | undefined {
  const pasted = PASTE.exec(data)?.[1];
  if (pasted !== undefined) return { kind: "text", text: pasted.replace(/\r\n?/g, "\n") };
  const id = keys.parseKey(data);
  const parts = id?.split("+") ?? [];
  // `ctrl++` is Ctrl and the plus key.
  const name = id?.endsWith("+") ? "+" : (parts.at(-1) ?? "");
  const held = parts.slice(0, -1).filter((part) => part in MODIFIERS);
  const modifiers = held.reduce((bits, part) => bits | (MODIFIERS[part] ?? 0), 0);
  const event = keys.isKeyRelease(data)
    ? ("up" as const)
    : keys.isKeyRepeat(data)
      ? ("repeat" as const)
      : ("down" as const);
  const command = COMMANDS.get(
    ["ctrl", "alt", "super", "shift"]
      .filter((part) => held.includes(part))
      .concat(name)
      .join("+"),
  );
  const named = NAMED.get(name);
  if (named) {
    const [key, code, keyCode, text] = named;
    return {
      kind: "key",
      event,
      key,
      code,
      keyCode,
      modifiers,
      command,
      ...(text !== undefined && !(modifiers & 7) ? { text } : {}),
    };
  }
  const chorded = (modifiers & 7) !== 0;
  const typed = chorded ? name : printable(keys, data, held.includes("shift"));
  if (!typed) return undefined;
  // An input method composes text no single key stands for.
  if ([...typed].length > 1 || !/^[\x20-\x7e]$/.test(typed))
    return event === "up" || chorded ? undefined : { kind: "text", text: typed };
  return {
    kind: "key",
    event,
    key: typed,
    ...characterKey(typed),
    modifiers,
    command,
    ...(chorded ? {} : { text: typed }),
  };
}
