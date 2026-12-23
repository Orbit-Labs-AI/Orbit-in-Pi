import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import type { AgyCli } from "../agy/cli.ts";
import { editState } from "../state/files.ts";
import { signInClaimsPath } from "../state/paths.ts";
import { isRunning } from "../system/processes.ts";
import type { Account } from "./account.ts";
import type { Accounts } from "./accounts.ts";
import { homeRemoval } from "./home.ts";
import { hasPiSignIn, nextAccountId } from "./pi-sign-ins.ts";
import { checkLogin, signIn, signOut } from "./sign-in.ts";

type Callbacks = Parameters<NonNullable<ProviderConfig["oauth"]>["login"]>[0];

const INSTRUCTIONS =
  "Sign in with the Google account for this Antigravity account (another browser profile or a private window keeps accounts apart), then paste the code it shows.";

/**
 * Keeps a new account's id for one sign-in until the returned function is called. Every open Pi window offers the id that
 * was free when it loaded, so without this the second one to add an account replaced the first one's sign-in.
 */
function claim(id: string): () => void {
  editState(signInClaimsPath(), (claims = {}) => {
    if (isRunning(Number(claims[id])))
      throw new Error(
        `Another sign-in is adding ${id} right now, maybe in another Pi window. Finish or cancel it, then add this account with /login.`,
      );
    return { ...claims, [id]: process.pid };
  });
  return () => {
    try {
      editState(signInClaimsPath(), ({ [id]: _done, ...claims } = {}) => claims);
    } catch {
      // It ends with this Pi.
    }
  };
}

/** Signs an account of Pi in to Google. Returns its email, if agy says it. */
export async function signInAccount(
  account: Account,
  cli: AgyCli,
  { signal, onAuth, onPrompt, onManualCodeInput }: Callbacks,
): Promise<string | undefined> {
  const { email } = await signIn(account, cli, {
    ...(signal ? { signal } : {}),
    showUrl: (url) => onAuth({ url, instructions: INSTRUCTIONS }),
    askCode: () => onManualCodeInput?.() ?? onPrompt({ message: "Paste the authorization code or callback URL" }),
  });
  return email;
}

/** The same for an account that is new, which is added under its email once the sign-in has succeeded. */
export async function addAccount(
  account: Account,
  accounts: Accounts,
  cli: AgyCli,
  callbacks: Callbacks,
): Promise<string | undefined> {
  const { id } = account;
  checkLogin(callbacks.signal);
  const release = claim(id);
  try {
    if (accounts.has(id) || hasPiSignIn(id))
      throw new Error(
        `${id} was added in another Pi window meanwhile. Open /login again to add this account as ${nextAccountId(accounts)}.`,
      );
    // Only a directory this attempt created can go: an old home may hold conversations but no token.
    const options = { recursive: true, mode: 0o700 } as const;
    mkdirSync(dirname(account.home), options);
    const discard = account.isManaged && mkdirSync(account.home, options) ? homeRemoval(account.home) : undefined;
    try {
      const email = await signInAccount(account, cli, callbacks);
      accounts.add({ id, label: email ?? id });
      return email;
    } catch (error) {
      if (discard && !account.hasToken && !accounts.has(id)) discard();
      throw error;
    }
  } finally {
    release();
  }
}

/** Deletes the Google sign-in of an account Pi has signed out, and says what the user should know. */
export async function signOutAccount(account: Account, cli: AgyCli): Promise<string> {
  const { id, home, isManaged, appDataDir } = account;
  if (!isManaged)
    return `Pi no longer uses ${id}. agy itself stays signed in in ${home}; \`agy logout\` there ends that too.`;
  await signOut(account, cli).catch(() => undefined);
  return account.hasToken
    ? `${id} is signed out of Pi, but its Google sign-in could not be deleted from ${appDataDir}. Delete antigravity-oauth-token-unified there.`
    : `${id}: its Google sign-in is deleted from this computer and its AGY processes are ended. Its conversations stay; /agy accounts remove ${id} --purge deletes them.`;
}
