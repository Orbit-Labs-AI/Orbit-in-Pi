import { createHash } from "node:crypto";
import { declaredName } from "../agy/bridge-names.ts";
import type { McpToolDefinition } from "../bridge/types.ts";
import { isRecord } from "../kit/json.ts";
import { scrubPiSystemPrompt } from "../text/pi-prompt.ts";

export const CARRIER_AGENT = "orbit-strict-codemode";

const DEFAULT_PROMPT =
  "You are running inside the pi coding agent harness. Follow user instructions precisely and concisely.";

/** How long results pass AGY's limits, which bridge/results.ts takes care of; the model has to know the convention. */
const RESULT_RULES = [
  "AGY cuts tool results over 10 kB unless they arrive in the error field, so complete long results arrive there too. Go by a result's first line: `Script completed` or `Tool completed` means the call succeeded, `Script failed` or `Tool failed` that it did not.",
  "A result over 48 kB (about 16,000 CJK characters), or over 10 kB when it holds an image, is saved to a file and shown as its head and tail: filter or slice in JS to stay below that.",
];

/** The tools AGY declares at the top level; codemode while Pi has not said which there are. */
export function eagerTools(tools: readonly McpToolDefinition[] = []): string[] {
  const names = [...new Set(tools.map(({ name }) => name.trim()).filter(Boolean))];
  return names.length ? names : ["codemode"];
}

export function carrierPrompt(systemPrompt: string): string {
  return scrubPiSystemPrompt(systemPrompt).trim() || DEFAULT_PROMPT;
}

/** Nothing of AGY's own. Pi's prompt is not in it: AGY appends that per session, so one carrier serves every prompt. */
export function agentFile(tools?: readonly McpToolDefinition[]): string {
  const declared = eagerTools(tools).map((name) => `\`${declaredName(name)}\``);
  const more = declared.length > 6 ? `, ... (${declared.length} total)` : "";
  return [
    "---",
    `name: ${CARRIER_AGENT}`,
    'description: "Orbit Labs strict Pi codemode carrier"',
    "mainAgent: true",
    "subagent: false",
    "model: inherit",
    "excludeDefaultComponents: true",
    "inheritCustomizations: false",
    "inheritMcp: true",
    "tools: []",
    "skills: []",
    "rules: []",
    "agents: []",
    "---",
    "",
    `Invoke Pi tools directly via ${declared.slice(0, 6).join(", ")}${more}; never call \`list_resources\`, \`read_resource\`, or \`manage_task\`.`,
    ...RESULT_RULES,
    "",
  ].join("\n");
}

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item,
  );
}

/** What AGY keeps for the life of a conversation; tool descriptions and the appended prompt it reads anew each time. */
export function agentHash(tools?: readonly McpToolDefinition[]): string {
  return hash(agentFile(tools));
}

/** What a running carrier has declared: with another catalog, a new carrier starts. Releases up to 0.0.21 bound conversations to it. */
export function carrierHash(tools: readonly McpToolDefinition[] = []): string {
  const catalog = tools.map(({ name, description, inputSchema }) => ({
    name: name.trim(),
    description: scrubPiSystemPrompt(description).trim(),
    inputSchema,
  }));
  return hash(`${agentFile(tools)}\0${canonicalJson(catalog)}`);
}
