import { shorten } from "../kit/layout/cells.ts";
import { List } from "../kit/layout/list.ts";
import { showPanel } from "../kit/layout/show.ts";
import { plainLine } from "../kit/text.ts";
import type { Prompt } from "./queue.ts";

interface PickOptions<T, A> {
  action?: string;
  selected?: T | undefined;
  shortcuts?: readonly { key: string; label: string; value: A }[];
}

export function pick<T, A = never>(
  { ui, signal }: Prompt,
  intro: string,
  options: readonly T[],
  label: (item: T) => string,
  { action = "answer", selected, shortcuts = [] }: PickOptions<T, A> = {},
): Promise<T | A | undefined> {
  const title = "AGY question";
  const items = options.map((item, index) => ({
    item,
    id: String(index),
    text: plainLine(label(item)) || `Option ${index + 1}`,
  }));
  return showPanel<T | A>(
    ui,
    (panel) => {
      const list = new List(panel, {
        title,
        intro,
        leave: "cancel",
        items: () => items,
        id: (item) => item.id,
        columns: [{ head: "", min: 10, lines: 2, cell: (item) => item.text }],
        empty: "No fields.",
        actions: () => shortcuts.map(({ key, label, value }) => ({ key, label, run: () => panel.close(value) })),
        detail: ({ text }) => ({ title, body: text }),
        choose: { label: action, run: ({ item }) => panel.close(item) },
      });
      if (selected !== undefined) list.select(String(options.indexOf(selected)));
      return list;
    },
    { signal, blocked: { kind: "question", message: title } },
  );
}

export function typeAnswer({ ui, signal }: Prompt, question: string): Promise<string | undefined> {
  return ui.input(shorten(plainLine(question), 27), "Type an answer", { signal, blockedKind: "question" });
}
