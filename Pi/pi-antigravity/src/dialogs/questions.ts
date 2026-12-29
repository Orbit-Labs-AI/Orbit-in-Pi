import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AskQuestionItem } from "../acp/types.ts";
import { lazy } from "../kit/lazy.ts";
import { plainLine } from "../kit/text.ts";
import { inDialog, type Prompt } from "./queue.ts";

const picker = lazy(() => import("./picker.ts"), "tui");

type Choice = { readonly option: string; readonly index: number } | "other" | "done";

async function ask(
  ctx: Prompt,
  title: string,
  { question, options, isMultiSelect }: AskQuestionItem,
): Promise<string | undefined> {
  const { pick, typeAnswer } = await picker();
  const chosen = new Set<number>();
  const typed: string[] = [];
  const choices: Choice[] = options.map((option, index) => ({ option: plainLine(option), index }));
  choices.push("other");
  if (isMultiSelect) choices.push("done");
  const label = (choice: Choice): string => {
    if (choice === "other") return "Other (type custom answer)…";
    if (choice === "done") return `Done (${chosen.size + typed.length} selected)`;
    if (!isMultiSelect) return choice.option;
    return `${chosen.has(choice.index) ? "[✓]" : "[ ]"} ${choice.option}`;
  };
  let selected: Choice | undefined;
  while (!ctx.signal.aborted) {
    const choice = await pick(ctx, title, choices, label, { selected });
    if (!choice) return undefined;
    selected = choice;
    if (typeof choice === "object") {
      if (!isMultiSelect) return choice.option;
      if (!chosen.delete(choice.index)) chosen.add(choice.index);
    } else if (choice === "other") {
      const answer = await typeAnswer(ctx, question);
      if (answer === undefined || !isMultiSelect) return answer?.trim();
      if (answer.trim()) typed.push(answer.trim());
    } else {
      const answers = [...options.filter((_, index) => chosen.has(index)).map(plainLine), ...typed];
      if (answers.length) return answers.join(", ");
      ctx.ui.notify("Select at least one option or press Esc to answer in the editor.", "info");
    }
  }
  return undefined;
}

/** Only a question not answered through a form needs an answer as the next prompt. */
export async function askQuestions(
  ctx: ExtensionContext,
  items: readonly AskQuestionItem[],
): Promise<string | undefined> {
  if (!items.length || items.some(({ handled }) => handled)) return undefined;
  return inDialog(ctx, undefined, async (prompt) => {
    const answered: string[] = [];
    for (const [index, item] of items.entries()) {
      const question = plainLine(item.question);
      const asked = items.length > 1 ? `[${index + 1}/${items.length}] ${question}` : question;
      const mode = item.isMultiSelect ? " (multi-select — toggle options, then choose Done)" : "";
      const title = [asked + mode, item.source].filter(Boolean).join("\n");
      const answer = await ask(prompt, title, item);
      if (!answer || prompt.signal.aborted) return undefined;
      answered.push(items.length > 1 ? `${index + 1}. ${question}\n   Answer: ${answer}` : answer);
    }
    return answered.join("\n\n") || undefined;
  });
}
