import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type SelectOptions = Parameters<ExtensionContext["ui"]["select"]>[2];

/** The items under labels of their own: Pi gives back only the label the user chose. */
export function labelled<T>(items: readonly T[], labelOf: (item: T) => string): Map<string, T> {
  const labels = new Map<string, T>();
  items.forEach((item, index) => {
    const base = labelOf(item).trim() || `Option ${index + 1}`;
    let label = base;
    for (let number = index + 1; labels.has(label); number++) label = `${base} (#${number})`;
    labels.set(label, item);
  });
  return labels;
}

export async function choose<T>(
  { ui }: Pick<ExtensionContext, "ui">,
  title: string,
  items: readonly T[],
  labelOf: (item: T) => string,
  options?: SelectOptions,
): Promise<T | undefined> {
  const labels = labelled(items, labelOf);
  const chosen = await ui.select(title, [...labels.keys()], options);
  return chosen === undefined ? undefined : labels.get(chosen);
}
