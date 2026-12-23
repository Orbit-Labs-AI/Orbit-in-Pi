import { hasWritableMethods } from "./compatibility.ts";

type Methods<T> = {
  [K in keyof T as Required<T>[K] extends (...args: never[]) => unknown ? K : never]-?: Required<T>[K];
};

export interface MethodPatch {
  undo(): void;
}

interface PatchOptions<T> {
  /** Says whose the change is, so a second copy of the plugin finds the class taken. */
  readonly owner: string;
  readonly needs?: readonly (keyof Methods<T> & string)[];
  /** Methods the class does not have yet; one that has them needs no patch. */
  readonly adds?: readonly (keyof Methods<T> & string)[];
}

/**
 * Puts own versions of methods on one of Pi's classes, for every instance, until `undo`. They get the native ones to
 * build on. Undefined, and nothing changed, when Pi has no such methods any more or someone else holds the class: two
 * wrappers around one method would undo each other in the wrong order.
 */
export function patchMethods<T extends object>(
  prototype: T,
  { adds = [], needs = [], owner }: PatchOptions<T>,
  replace: (native: Readonly<Methods<T>>) => Partial<Methods<T>> & ThisType<T>,
): MethodPatch | undefined {
  // SAFETY: only the methods checked below are read from it and written to it.
  const target = prototype as unknown as Record<string | symbol, unknown>;
  const claim = Symbol.for(`orbit.pi-rich-content.${owner}`);
  const replaced = new Map<string | symbol, unknown>();
  // Read when a method is called, which is after it was put in place.
  const native = new Proxy(target, { get: (_target, name) => replaced.get(name) ?? target[name] });
  const own = Object.entries(replace(native as Methods<T>));
  const added = new Set<string>(adds);
  const names = [...own.map(([name]) => name).filter((name) => !added.has(name)), ...needs];
  if (target[claim] || !Object.isExtensible(target) || !hasWritableMethods(target, names)) return undefined;
  if (adds.some((name) => name in target)) return undefined;
  for (const [name, method] of own) {
    replaced.set(name, target[name]);
    target[name] = method;
  }
  const token = {};
  target[claim] = token;
  return {
    undo() {
      // Another load may hold the class by now.
      if (target[claim] !== token) return;
      for (const [name, method] of own) {
        if (target[name] !== method) continue;
        if (added.has(name)) delete target[name];
        else target[name] = replaced.get(name);
      }
      delete target[claim];
    },
  };
}
