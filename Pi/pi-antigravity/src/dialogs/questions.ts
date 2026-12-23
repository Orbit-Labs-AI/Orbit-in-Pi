import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AskQuestionItem } from "../acp/types.ts";
import { plainAgyLine } from "../text/plain.ts";
import { choose } from "./choice.ts";

type Asking = Pick<ExtensionContext, "ui">;
type Choice = { readonly option: string; readonly index: number } | "other" | "done";

const OTHER = "Other (type custom answer)…";
const OPTIONS = { blockedKind: "question" } as const;

const optionsOf = ({ options }: AskQuestionItem): Choice[] => options.map((option, index) => ({ option, index }));

async function askOne(ctx: Asking, title: string, question: AskQuestionItem): Promise<string | undefined> {
  const label = (choice: Choice): string => (typeof choice === "object" ? choice.option : OTHER);
  const choice = await choose(ctx, title, [...optionsOf(question), "other" as const], label, OPTIONS);
  if (!choice || typeof choice === "object") return choice?.option;
  return (await ctx.ui.input(title, "Type your answer…", OPTIONS))?.trim();
}

async function askSeveral(ctx: Asking, title: string, question: AskQuestionItem): Promise<string | undefined> {
  const chosen = new Set<number>();
  const typed: string[] = [];
  const label = (choice: Choice): string => {
    if (choice === "other") return OTHER;
    if (choice === "done") return `✓ Done (${chosen.size + typed.length} selected)`;
    return `${chosen.has(choice.index) ? "[✓]" : "[ ]"} ${choice.option}`;
  };
  for (;;) {
    const choices: Choice[] = [...optionsOf(question), "other", "done"];
    const asked = `${title} (multi-select — toggle options, then choose Done)`;
    const choice = await choose(ctx, asked, choices, label, OPTIONS);
    if (!choice) return undefined;
    if (typeof choice === "object") {
      if (!chosen.delete(choice.index)) chosen.add(choice.index);
    } else if (choice === "other") {
      const answer = await ctx.ui.input(title, "Type custom answer…", OPTIONS);
      if (answer === undefined) return undefined;
      if (answer.trim()) typed.push(answer.trim());
    } else {
      const answers = [...question.options.filter((_, index) => chosen.has(index)), ...typed];
      if (answers.length) return answers.join(", ");
      ctx.ui.notify("Select at least one option or press Esc to answer in the editor.", "info");
    }
  }
}

/** Asks the user what AGY's `ask_question` wants to know. Undefined when they leave a question to answer in the editor. */
export async function askQuestions(ctx: Asking, items: readonly AskQuestionItem[]): Promise<string | undefined> {
  const answered: string[] = [];
  for (const [index, item] of items.entries()) {
    const question = {
      ...item,
      question: plainAgyLine(item.question, 500),
      options: item.options.map((option) => plainAgyLine(option)),
    };
    const title = items.length > 1 ? `[${index + 1}/${items.length}] ${question.question}` : question.question;
    const answer = await (item.isMultiSelect ? askSeveral : askOne)(ctx, title, question);
    if (!answer) return undefined;
    answered.push(items.length > 1 ? `${index + 1}. ${item.question}\n   Answer: ${answer}` : answer);
  }
  return answered.join("\n\n") || undefined;
}
