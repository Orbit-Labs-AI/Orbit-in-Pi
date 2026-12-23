const REFERENCE = /\$(?:([$!])|\{([^}]*)\}|([A-Za-z_]\w*))/g;
const NAME = /^[A-Za-z_]\w*$/;

/** Such as `!op read …`: Pi runs it to get the key. The text itself must never be sent as one. */
export function isCommand(key: string): boolean {
  return key.startsWith("!");
}

export function isReference(key: string): boolean {
  return /^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})$/.test(key);
}

/** Fills in `$NAME`, `${NAME}`, `$$` and `$!` as Pi's resolveConfigValue does; undefined when a variable is missing. */
export function fillTemplate(template: string, lookup: (name: string) => string | undefined): string | undefined {
  if (!template || isCommand(template)) return undefined;
  let missing = false;
  const filled = template.replace(REFERENCE, (whole: string, literal?: string, braced?: string, bare?: string) => {
    if (literal) return literal;
    const name = braced ?? bare ?? "";
    if (!NAME.test(name)) return whole;
    const value = lookup(name);
    missing ||= !value;
    return value ?? "";
  });
  return missing ? undefined : filled;
}
