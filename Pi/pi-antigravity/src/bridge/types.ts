/** How long Pi may take over one tool call. AGY's own limit is three minutes, which a build or a test run exceeds. */
export const PARK_TIMEOUT_MS = 30 * 60 * 1000;

export const TOKEN_HEADER = "x-bridge-token";
/** The header that tells the Pi sessions apart that share an AGY process. */
export const SESSION_HEADER = "x-pi-session-id";

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly _meta?: Record<string, unknown>;
}

export interface McpEndpointInfo {
  readonly port: number;
  readonly url: string;
  readonly token: string;
}

export interface BridgeTools {
  readonly definitions: readonly McpToolDefinition[];
  /** Whether every other tool is called from a codemode script. */
  readonly throughCodemode: boolean;
}
