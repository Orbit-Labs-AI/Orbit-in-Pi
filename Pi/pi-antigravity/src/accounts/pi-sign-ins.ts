import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { HOST_JSON_BYTES, readJsonFile } from "../kit/json.ts";
import type { Account } from "./account.ts";
import type { Accounts } from "./accounts.ts";

/** Every provider here signs in with a Google account of its own; /login lists them side by side under this name. */
export const PROVIDER_NAME = "Antigravity (AGY)";

/** The entry of an account in /login and /logout. */
export const loginEntry = ({ label, id }: Pick<Account, "label" | "id">): string => `${PROVIDER_NAME} · ${label || id}`;

/** The providers Pi holds a sign-in for, never the credentials; undefined while auth.json cannot be read. */
export function piSignIns(agentDir: string = getAgentDir()): Set<string> | undefined {
  const read = readJsonFile(join(agentDir, "auth.json"), HOST_JSON_BYTES);
  return read.state === "read" ? new Set(Object.keys(read.value)) : undefined;
}

/** Whether the user signed in to an account through /login; agy's own token lies in the account's home. */
export function hasPiSignIn(accountId: string): boolean {
  return piSignIns()?.has(accountId) === true;
}

/** The id a new account gets: never one auth.json still has a sign-in for, or a removed account's would carry over. */
export function nextAccountId(accounts: Accounts): string {
  return accounts.nextId(piSignIns());
}
