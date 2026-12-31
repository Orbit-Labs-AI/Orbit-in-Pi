import type { AcpMcpServer } from "../acp/types.ts";
import { BRIDGE_SERVER } from "../agy/bridge-names.ts";
import { SESSION_HEADER, TOKEN_HEADER, type McpEndpointInfo } from "../bridge/types.ts";
import { CARRIER_AGENT } from "./agent.ts";
import type { CarrierHome } from "./home.ts";

const common = (logFile: string): string[] => ["--log-file", logFile, "--disable-telemetry"];

export function strictArguments(home: Pick<CarrierHome, "dir">, logFile: string): string[] {
  const agent = ["--agent", CARRIER_AGENT, "--include-default-customizations=false", "--gemini-dir", home.dir];
  return ["acp", ...agent, ...common(logFile)];
}

export function orchestrationArguments(logFile: string, options?: { readonly skipPermissions?: boolean }): string[] {
  return [
    "acp",
    "--include-default-customizations=true",
    ...(options?.skipPermissions ? ["--dangerously-skip-permissions"] : []),
    ...common(logFile),
  ];
}

/** Pi's tools for a session of the orchestration profile; the carrier has them in its home. */
export function bridgeServers(endpoint: McpEndpointInfo | null, piSessionId?: string): AcpMcpServer[] {
  if (!endpoint) return [];
  const headers = [
    { name: TOKEN_HEADER, value: endpoint.token },
    ...(piSessionId ? [{ name: SESSION_HEADER, value: piSessionId }] : []),
  ];
  return [{ name: BRIDGE_SERVER, type: "http", url: endpoint.url, headers }];
}
