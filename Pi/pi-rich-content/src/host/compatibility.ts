/** Compatibility comes from the APIs the plugin uses, never from a Pi version label. */
export function hasMethods(value: unknown, names: readonly string[]): boolean {
  if (!value || (typeof value !== "object" && typeof value !== "function")) return false;
  return names.every((name) => typeof (value as Record<string, unknown>)[name] === "function");
}

export function hasWritableMethods(value: unknown, names: readonly string[]): boolean {
  return (
    hasMethods(value, names) && names.every((name) => Object.getOwnPropertyDescriptor(value, name)?.writable === true)
  );
}
