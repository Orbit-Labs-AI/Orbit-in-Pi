import { problem, type Form, type FormAnswer, type FormField, type FormOption, type FormValue } from "../acp/forms.ts";
import { Reader } from "../kit/layout/reader.ts";
import { showPanel } from "../kit/layout/show.ts";
import { plainLine, plainText } from "../kit/text.ts";
import { pick, typeAnswer } from "./picker.ts";
import type { Prompt } from "./queue.ts";

const OMIT = Symbol("omit");
type Edited = FormValue | typeof OMIT | undefined;
type Selection = FormOption | "done" | "omit";

const fieldName = ({ title, name }: FormField): string => plainLine(title || name);

/** The words of an option. AGY numbers the values behind them, which only tell two of the same title apart. */
function optionName({ options = [] }: FormField, { value, title }: FormOption): string {
  const isAlone = options.filter((option) => option.title === title).length === 1;
  return plainLine(title && isAlone ? title : `${title} (${JSON.stringify(value)})`);
}

function valueText(field: FormField, value: FormValue | undefined): string {
  if (value === undefined) return field.required ? "Required" : "Not set";
  if (!field.options) return plainLine(JSON.stringify(value));
  const chosen = field.options.filter((option) => [value].flat().includes(option.value));
  return chosen.map((option) => optionName(field, option)).join(", ") || "None";
}

async function select(ctx: Prompt, field: FormField, value: FormValue | undefined, title: string): Promise<Edited> {
  const multi = field.type === "array";
  const selected = new Set(Array.isArray(value) ? value : []);
  const options = field.options ?? [];
  const choices: Selection[] = [...options];
  if (multi) choices.push("done");
  if (!field.required) choices.push("omit");
  const label = (item: Selection): string => {
    if (item === "omit") return "Leave out";
    if (item === "done") return `Done (${selected.size} selected)`;
    const mark = selected.has(item.value) || item.value === value ? "[✓]" : "[ ]";
    return [`${mark} ${optionName(field, item)}`, plainLine(item.description)].filter(Boolean).join(" · ");
  };
  let cursor = options.find((option) => selected.has(option.value) || option.value === value);
  while (!ctx.signal.aborted) {
    const choice = await pick(ctx, title, choices, label, { action: multi ? "toggle" : "choose", selected: cursor });
    if (!choice) return undefined;
    if (choice === "omit") return OMIT;
    if (choice === "done") return [...selected];
    if (!multi) return choice.value;
    cursor = choice;
    if (!selected.delete(choice.value)) selected.add(choice.value);
  }
  return undefined;
}

async function edit(ctx: Prompt, field: FormField, value: FormValue | undefined, source: string): Promise<Edited> {
  const title = [fieldName(field), plainText(field.description), field.required ? "Required" : "Optional", source]
    .filter(Boolean)
    .join("\n");
  if (field.options) return select(ctx, field, value, title);
  if (field.type === "boolean") {
    const labels = ["Yes", "No", ...(field.required ? [] : ["Leave out"])];
    const answer = await pick(ctx, title, labels, (label) => label);
    if (answer === "Leave out" && !field.required) return OMIT;
    return answer === "Yes" ? true : answer === "No" ? false : undefined;
  }
  if (!field.required && value !== undefined) {
    const choice = await pick(ctx, title, ["Edit", "Leave out"], (label) => label);
    if (choice !== "Edit") return choice === "Leave out" ? OMIT : undefined;
  }
  const kind = field.format ?? field.type;
  const typed = await typeAnswer(ctx, `${fieldName(field)} · ${kind}`);
  if (typed === undefined) return undefined;
  if (field.type === "string") return typed;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(typed.trim()) ? Number(typed) : Number.NaN;
}

type Review = "review" | "decline";

function review({ ui, signal }: Prompt, body: string): Promise<"send" | "edit" | "decline" | undefined> {
  const title = "Review answers";
  return showPanel<"send" | "edit" | "decline">(
    ui,
    (panel) =>
      new Reader(() => ({
        title,
        body,
        leave: "cancel",
        actions: [
          { key: "e", label: "Edit", run: () => panel.close("edit") },
          { key: "d", label: "Decline", run: () => panel.close("decline") },
          { key: "s", label: "Submit", afterReading: true, run: () => panel.close("send") },
        ],
      })),
    { signal, blocked: { kind: "question", message: title } },
  );
}

export async function fillForm(ctx: Prompt, form: Form, source: string): Promise<FormAnswer> {
  const { ui, signal } = ctx;
  const { fields } = form;
  const values = new Map<string, FormValue>();
  const changed = new Set<string>();
  for (const { name, initial } of fields) if (initial !== undefined) values.set(name, initial);
  const label = (field: FormField): string => {
    const { name, initial, description } = field;
    const isDefault = !changed.has(name) && initial !== undefined;
    const answer = valueText(field, values.get(name));
    return [`${fieldName(field)}: ${answer}${isDefault ? " (default)" : ""}`, plainLine(description)]
      .filter(Boolean)
      .join(" · ");
  };
  const title = [plainText(form.message), source, "No secrets"].join("\n");
  let selected: FormField | undefined;
  while (!signal.aborted) {
    const actions: { key: string; label: string; value: Review }[] = [{ key: "d", label: "Decline", value: "decline" }];
    if (fields.every((field) => !problem(field, values.get(field.name))))
      actions.push({ key: "r", label: "Review", value: "review" });
    const choice = await pick(ctx, title, fields, label, { action: "edit", selected, shortcuts: actions });
    if (!choice || signal.aborted) break;
    if (choice === "decline") return { action: "decline" };
    if (choice === "review") {
      const result = await review(ctx, [title, ...fields.map(label)].join("\n"));
      if (!result || signal.aborted) break;
      if (result === "send") return { action: "accept", content: Object.fromEntries(values) };
      if (result === "decline") return { action: "decline" };
      continue;
    }
    selected = choice;
    let value = values.get(choice.name);
    while (!signal.aborted) {
      const answer = await edit(ctx, choice, value, source);
      if (answer === undefined || signal.aborted) return { action: "cancel" };
      value = answer === OMIT ? undefined : answer;
      const issue = problem(choice, value);
      if (issue) {
        ui.notify(`${fieldName(choice)}: ${issue}`, "warning");
        continue;
      }
      changed.add(choice.name);
      if (value === undefined) values.delete(choice.name);
      else values.set(choice.name, value);
      break;
    }
  }
  return { action: "cancel" };
}
