import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Account } from "../accounts/account.ts";
import { linkFolder } from "../accounts/home.ts";
import { BRIDGE_SERVER } from "../agy/bridge-names.ts";
import { PARK_TIMEOUT_MS, TOKEN_HEADER, type McpEndpointInfo, type McpToolDefinition } from "../bridge/types.ts";
import { stateWritesBlocked } from "../state/files.ts";
import { acpHomesDir } from "../state/paths.ts";
import { isRunning } from "../system/processes.ts";
import { agentFile, CARRIER_AGENT, eagerTools } from "./agent.ts";

/** `strict-<random>-<process id>`: the id tells later starts whose homes are left over. */
const HOME_NAME = /^strict-[a-f0-9]+-(\d+)$/;

/** AGY's MCP configuration with Pi's tools as the only server, each declared at the top level instead of behind a wrapper. */
function mcpConfig(endpoint: McpEndpointInfo | null, tools?: readonly McpToolDefinition[]): object {
  if (!endpoint) return { mcpServers: {} };
  const server = {
    url: endpoint.url,
    headers: { [TOKEN_HEADER]: endpoint.token },
    timeoutSeconds: PARK_TIMEOUT_MS / 1000,
    tools: Object.fromEntries(eagerTools(tools).map((name) => [name, { eager: true }])),
  };
  return { mcpServers: { [BRIDGE_SERVER]: server } };
}

interface CarrierSpec {
  readonly account: Pick<Account, "appDataDir">;
  readonly endpoint: McpEndpointInfo | null;
  readonly tools?: readonly McpToolDefinition[];
}

/** The carrier's agent, Pi's tools and a link to the account's data; none of the user's rules, skills or hooks. */
export class CarrierHome {
  readonly dir: string;

  constructor({ account, endpoint, tools }: CarrierSpec, folder: string = acpHomesDir()) {
    if (stateWritesBlocked()) throw new Error("Pi Antigravity was uninstalled in this Pi session.");
    this.dir = join(folder, `strict-${randomBytes(8).toString("hex")}-${process.pid}`);
    try {
      const config = join(this.dir, "config");
      this.#write(join(config, "agents", CARRIER_AGENT), "agent.md", agentFile(tools));
      this.#write(config, "mcp_config.json", JSON.stringify(mcpConfig(endpoint, tools), null, 2));
      this.#write(config, "hooks.json", "{}");
      mkdirSync(account.appDataDir, { recursive: true, mode: 0o700 });
      linkFolder(account.appDataDir, join(this.dir, "antigravity-cli"));
    } catch (error) {
      this.remove();
      throw error;
    }
  }

  /** AGY may still be closing its databases when its process has just ended. */
  remove(): void {
    try {
      rmSync(this.dir, { recursive: true, force: true });
    } catch {
      void rm(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    }
  }

  #write(folder: string, name: string, content: string): void {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, name), content, { mode: 0o600 });
  }
}

/** Removes the homes of Pi processes that ended without doing it. */
export function sweepCarrierHomes(folder: string = acpHomesDir()): void {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    const owner = HOME_NAME.exec(name)?.[1];
    if (owner && !isRunning(Number(owner))) rmSync(join(folder, name), { recursive: true, force: true });
  }
}
