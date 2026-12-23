/** The MCP server that gives AGY Pi's tools, as AGY knows it. */
export const BRIDGE_SERVER = "pi-bridge";

/** AGY numbers a server whose name is taken, and writes the dash as an underscore in places. */
export function isBridgeServer(name: string | undefined): boolean {
  return /^pi[-_]bridge(?:-\d+)?$/i.test(name ?? "");
}

export const declaredName = (tool: string): string => `mcp_${BRIDGE_SERVER}_${tool}`;

/** The tool of Pi that a declared name, or `pi-bridge/<tool>`, stands for. */
export function bridgeTool(name: string | undefined): string | undefined {
  return /^(?:mcp_pi[-_]bridge(?:-\d+)?_|pi[-_]bridge(?:-\d+)?[/:])(.+)$/i.exec(name ?? "")?.[1];
}
