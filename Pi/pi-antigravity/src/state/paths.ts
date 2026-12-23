import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "../identity.ts";
import { dataDirectory } from "../kit/package.ts";

const inState =
  (...parts: string[]) =>
  (agentDir: string = getAgentDir()): string =>
    join(dataDirectory(agentDir, IDENTITY), ...parts);

export const antigravityDir = inState();
export const sessionsPath = inState("sessions.json");
export const modelsCachePath = inState("models-cache.json");
export const agyUpdatePath = inState("agy-update.json");
/** Usage that waits for a Pi session that is not active, one file per session. */
export const pendingUsageDir = inState("pending-usage");
export const acpHomesDir = inState("acp-homes");
export const accountsDir = inState("accounts");
/** Which Pi process adds which account right now. */
export const signInClaimsPath = inState("adding-accounts.json");
export const savedTextsDir = inState("spill");
export const acpLogsDir = inState("logs");

const inFileName = (text: string, fallback: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-") || fallback;

export function accountHomeDir(accountId: string, agentDir?: string): string {
  return join(accountsDir(agentDir), inFileName(accountId, "account"));
}

export function acpLogPath(profile: string, accountId: string, agentDir?: string): string {
  return join(acpLogsDir(agentDir), `acp-${inFileName(accountId, "account")}-${inFileName(profile, "acp")}.log`);
}
