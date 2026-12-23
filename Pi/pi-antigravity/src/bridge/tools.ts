import type { Tool } from "@earendil-works/pi-ai";
import { scrubPiSystemPrompt } from "../text/pi-prompt.ts";
import { plainObject } from "../values.ts";
import type { BridgeTools, McpToolDefinition } from "./types.ts";

export const CODEMODE = "codemode";

/** A tool's parameters as plain JSON Schema: Pi's own have symbols and functions beside it. */
function inputSchema(parameters: unknown): Record<string, unknown> {
  const anything = { type: "object", properties: {}, additionalProperties: true };
  try {
    return plainObject(JSON.parse(JSON.stringify(parameters))) ?? anything;
  } catch {
    return anything;
  }
}

const definition = ({ name, description, parameters }: Tool): McpToolDefinition => ({
  name,
  description: scrubPiSystemPrompt(description ?? ""),
  inputSchema: inputSchema(parameters),
  // Without it AGY declares only a wrapper that has to look the tool up first.
  _meta: { "antigravity/alwaysLoad": true },
});

/** In codemode-only mode: codemode, and after it only the tools no script can call. Without codemode, none. */
export function selectBridgeTools(
  tools: readonly Tool[],
  codemodeOnly: boolean,
  modelOnly: ReadonlySet<string> = new Set(),
): BridgeTools {
  if (!codemodeOnly) return { throughCodemode: false, definitions: tools.map(definition) };
  const codemode = tools.find(({ name }) => name === CODEMODE);
  if (!codemode) return { throughCodemode: false, definitions: [] };
  const beside = tools.filter((tool) => tool !== codemode && modelOnly.has(tool.name));
  return { throughCodemode: true, definitions: [codemode, ...beside].map(definition) };
}
