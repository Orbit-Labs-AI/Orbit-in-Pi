import { contentText, jsonLength, lengthOf, prettyJson } from "../content.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import type { PiView } from "../pi-view.ts";
import type { CategoryKey } from "../protocol/snapshot.ts";
import { BlockIndex, type ContextBlock } from "./blocks.ts";

/** The sections Pi itself writes; any other comes from an extension. */
const PI_SECTIONS: ReadonlySet<string> = new Set([
  "preamble",
  "tools",
  "rules",
  "docs",
  "addendum",
  "project_context",
  "skills",
  "model",
  "cwd",
]);
/** Sections that describe tools instead of declaring them. */
const TOOL_SECTIONS: Readonly<Record<string, { title: string; badge: string }>> = {
  codemode: { title: "Codemode Tools & Namespaces", badge: "codemode" },
  mcp_servers: { title: "MCP Servers", badge: "mcp" },
};
const PROJECT_FILE = /<project_instructions\s+path="([^"]+)"[^>]*>([\s\S]*?)<\/project_instructions>/g;
const SKILL = /<skill>([\s\S]*?)<\/skill>/g;

interface ToolDeclaration {
  readonly name: string;
  readonly description?: unknown;
  readonly parameters?: unknown;
}

/** What Pi tells extensions about a prompt before it starts. */
export interface PromptOptions {
  readonly systemPrompt?: string | undefined;
  readonly contextFiles: readonly { readonly path: string; readonly content: string }[];
}

function textBlock(block: Omit<ContextBlock, "characters" | "text">, content: string): ContextBlock {
  return { ...block, characters: content.length, text: () => content };
}

const isTool = (value: unknown): value is JsonRecord & ToolDeclaration =>
  isRecord(value) && typeof value.name === "string";

const toolsIn = (list: unknown): ToolDeclaration[] => (Array.isArray(list) ? list.filter(isTool) : []);

/** The system prompt and the tools in effect. Pi changes them with further system messages, each on top of the last. */
export class SystemPrompt {
  readonly #texts: string[] = [];
  readonly #sections = new Map<string, string>();
  readonly #tools = new Map<string, ToolDeclaration>();

  apply({ content, sections, toolsAdded, toolsRemoved }: JsonRecord): void {
    const text = contentText(content);
    if (text) this.#texts.push(text);
    for (const [name, value] of Object.entries(isRecord(sections) ? sections : {})) {
      if (typeof value === "string") this.#sections.set(name, value);
      else if (value === null) this.#sections.delete(name);
    }
    for (const tool of toolsIn(toolsAdded)) this.#tools.set(tool.name, tool);
    for (const { name } of toolsIn(toolsRemoved)) this.#tools.delete(name);
  }

  blocks(pi: PiView, options: PromptOptions): BlockIndex {
    const index = new BlockIndex();
    const { tools } = pi;
    const text = this.#texts.join("\n\n");
    const forced = this.#sections.size ? undefined : (options.systemPrompt ?? pi.systemPrompt);
    const main = { category: "system_prompt", badge: "system" } as const;
    if (forced)
      index.add(textBlock({ ...main, id: "sys:forced", title: "System Prompt (forced)", harness: true }, forced));
    else if (text) {
      const [id, title] = this.#sections.size ? ["sys:base", "Base System Content"] : ["sys:prompt", "System Prompt"];
      index.add(textBlock({ ...main, id, title }, text));
    }
    for (const [name, section] of this.#sections) if (section) this.#addSection(index, name, section);
    if (!index.blocks("rules_context").length)
      for (const [at, { path, content }] of options.contextFiles.entries())
        index.add(ruleFile(`sys:opt-file:${at}`, path, content));
    const sources = new Map(tools.map(({ name, sourceInfo }) => [name, sourceInfo?.source]));
    for (const tool of this.#declared(pi, tools)) addTool(index, tool, sources.get(tool.name));
    return index;
  }

  #addSection(index: BlockIndex, name: string, section: string): void {
    const described = Object.hasOwn(TOOL_SECTIONS, name) ? TOOL_SECTIONS[name] : undefined;
    if (name === "project_context") addProjectFiles(index, section);
    else if (name === "skills") addSkills(index, section);
    else if (described)
      index.add(textBlock({ ...described, id: `sys:${name}`, category: "tool_defs", harness: true }, section));
    else if (PI_SECTIONS.has(name)) {
      const block = { id: `sys:${name}`, title: `System: ${name}`, badge: name, harness: name === "addendum" };
      index.add(textBlock({ ...block, category: "system_prompt" }, section));
    } else {
      const block = { id: `sys:harness:${name}`, title: `Section: ${name}`, badge: "harness", harness: true };
      index.add(textBlock({ ...block, category: "harness_injected" }, section));
    }
  }

  /** The tools the model is told of. With codemode alone, the direct ones stand in its description instead. */
  #declared({ activeTools, settings }: PiView, tools: PiView["tools"]): ToolDeclaration[] {
    const active = tools.filter(({ name }) => !activeTools || activeTools.has(name));
    const declared = this.#tools.size ? [...this.#tools.values()] : active;
    const only = settings?.codemode?.mode === "only" && active.some(({ name }) => name === "codemode");
    if (!only) return declared;
    const direct = new Set(tools.filter(({ exposure }) => exposure === "direct").map(({ name }) => name));
    return declared.filter(({ name }) => name === "codemode" || !direct.has(name));
  }
}

function ruleFile(id: string, path: string, content: string): ContextBlock {
  const block = {
    id,
    category: "rules_context",
    title: path,
    badge: "AGENTS",
    harness: true,
    sourcePath: path,
  } as const;
  return textBlock(block, content);
}

function addProjectFiles(index: BlockIndex, section: string): void {
  const files = [...section.matchAll(PROJECT_FILE)];
  for (const [at, [, path = "", content = ""]] of files.entries())
    index.add(ruleFile(`sys:project:${at}`, path, content.trim()));
  if (files.length) return;
  const title = "Project Context & Rules";
  index.add(
    textBlock({ id: "sys:project_context", category: "rules_context", title, badge: "rules", harness: true }, section),
  );
}

/** Each skill is a block; the text around them counts too. */
function addSkills(index: BlockIndex, section: string): void {
  const category: CategoryKey = "skills";
  const skills = [...section.matchAll(SKILL)];
  index.count(category, section.length);
  if (!skills.length)
    index.list(textBlock({ id: "sys:skills", category, title: "Available Skills", badge: "skills" }, section));
  for (const [at, [block, body = ""]] of skills.entries()) {
    const name = /<name>([^<]+)<\/name>/.exec(body)?.[1]?.trim() ?? `skill-${at + 1}`;
    index.list(textBlock({ id: `sys:skill:${at}:${name}`, category, title: name, badge: "skill" }, block));
  }
}

function addTool(index: BlockIndex, { name, description, parameters }: ToolDeclaration, source = "tool"): void {
  const about = typeof description === "string" ? description : "";
  index.add({
    id: `tool:${name}`,
    category: "tool_defs",
    title: name,
    badge: name === "codemode" ? name : name.startsWith("mcp__") ? "mcp" : source,
    characters: name.length + lengthOf(description) + jsonLength(parameters),
    harness: name === "codemode",
    text: () => `${name}\n${about}${parameters === undefined ? "" : `\n\nParameters:\n${prettyJson(parameters)}`}`,
  });
}
