import { isAccountId, type Account, type AccountEntry } from "../accounts/account.ts";
import { homeRemoval } from "../accounts/home.ts";
import { hasPiSignIn, loginEntry, nextAccountId } from "../accounts/pi-sign-ins.ts";
import { signInStatus } from "../accounts/sign-in.ts";
import { PROVIDER_ID } from "../identity.ts";
import { UsageError } from "../kit/command/hub.ts";
import { confirmChange } from "../kit/lifecycle/interaction.ts";
import { modelOn } from "../models/choice.ts";
import { sweepAcpLogs } from "../pool/logs.ts";
import type { AccountPoolStatus } from "../pool/types.ts";
import type { CommandCall } from "./call.ts";
import { report, section } from "./report.ts";

const SIGN_IN = "/login → Sign in with an account → Antigravity (AGY) · add account";

type Action = (call: CommandCall, words: readonly string[]) => Promise<void> | void;

const ACTIONS: Readonly<Record<string, Action>> = {
  list,
  add,
  remove,
  rename,
  login: async (call, [id]) => {
    const account = await pick(call, id, "Sign in which Antigravity account?");
    if (account) call.say(`Sign in to ${account.id} with /login: Sign in with an account → ${loginEntry(account)}.`);
  },
  logout: async (call, [id]) => {
    const account = await pick(call, id, "Sign out which Antigravity account?");
    if (account)
      call.say(
        `Sign out of ${account.id} with /logout → ${loginEntry(account)}. That also deletes its Google sign-in from this computer; /agy accounts remove ${account.id} --purge deletes its conversations too.`,
      );
  },
};

export async function accounts(call: CommandCall): Promise<void> {
  const [action = "list", ...words] = call.words;
  const run = Object.hasOwn(ACTIONS, action.toLowerCase()) ? ACTIONS[action.toLowerCase()] : undefined;
  if (!run) throw new UsageError(`Usage: /agy accounts [${Object.keys(ACTIONS).join("|")}]`);
  await run(call, words);
}

function known({ runtime }: CommandCall, id = ""): Account {
  const account = runtime.accounts.find(id);
  if (account) return account;
  const configured = runtime.accounts.ids.join(", ") || "none";
  throw new UsageError(`${id ? `Unknown account "${id}".` : "Which account?"} Configured accounts: ${configured}`);
}

/** The account the user names, or means, or chooses. */
async function pick(call: CommandCall, id: string | undefined, title: string): Promise<Account | undefined> {
  const { all } = call.runtime.accounts;
  if (id) return known(call, id);
  if (!all.length) throw new UsageError(`No Antigravity accounts configured yet. Add one with ${SIGN_IN}.`);
  const active = all.find((account) => account.id === call.ctx.model?.provider);
  if (active || all.length === 1 || !call.ctx.hasUI) return active ?? all[0];
  const { choose } = await import("../dialogs/choice.ts");
  return choose(call.ctx, title, all, ({ id: name, label }) => [name, label].filter(Boolean).join(" · "));
}

function processes({ strict, orchestration }: AccountPoolStatus): string {
  const plan = strict.capabilities?.plan;
  const running = [
    ...(strict.alive ? [`strict pid ${strict.pid ?? "?"}`] : []),
    ...(orchestration.alive ? [`orchestration pid ${orchestration.pid ?? "?"}`] : []),
    ...(plan ? [plan] : []),
  ];
  return running.join(" · ") || "idle";
}

async function list(call: CommandCall): Promise<void> {
  const { accounts: configured, cli, pool } = call.runtime;
  const { all } = configured;
  if (!all.length) {
    call.say(`No Antigravity account yet. Add one and sign in: ${SIGN_IN}`);
    return;
  }
  /** Usable once Pi has its sign-in and agy its token. */
  const signIn = async (account: Account): Promise<string> => {
    if (!hasPiSignIn(account.id)) return "not signed in: /login";
    const { signedIn, email } = await signInStatus(account, cli);
    if (!signedIn) return "agy signed out: sign in again with /login";
    return email ? `signed in (${email})` : "signed in";
  };
  const signIns = await call.waitFor("Asking agy who is signed in…", Promise.all(all.map(signIn)));
  await report(call, `Antigravity accounts (${all.length})`, [
    ...all.map(({ id, name, home }, index) =>
      section([id, name].filter(Boolean).join(" · "), [
        ["sign-in", signIns[index] ?? ""],
        ["agy", processes(pool.status(id))],
        ["home", home],
      ]),
    ),
    section("What you can do", [
      ["add, sign in", `${SIGN_IN}, or the account's own entry`],
      ["sign out", "/logout"],
      ["rename", "/agy accounts rename <id> <name>"],
      ["remove", "/agy accounts remove <id>"],
      ["quota", "/agy usage all"],
    ]),
  ]);
}

/** What `add` was given: an id, a number that stands for one, or only a name. */
function newAccount(words: readonly string[], freeId: string): AccountEntry {
  const [first = "", ...others] = words;
  const wanted = /^\d{1,4}$/.test(first) ? `${PROVIDER_ID}-${Number(first)}` : first.toLowerCase();
  if (wanted === PROVIDER_ID || wanted === "default" || wanted === `${PROVIDER_ID}-0`)
    throw new UsageError(`Account ids are ${PROVIDER_ID}-1, ${PROVIDER_ID}-2 or ${PROVIDER_ID}-<name>.`);
  if (!wanted.startsWith(`${PROVIDER_ID}-`)) return { id: freeId, label: words.join(" ") || defaultName(freeId) };
  if (!isAccountId(wanted))
    throw new UsageError(`"${first}" is no account id; use ${PROVIDER_ID}-<lowercase-letters-digits-hyphens>.`);
  return { id: wanted, label: others.join(" ") || defaultName(wanted) };
}

const defaultName = (id: string): string => `Antigravity ${id.slice(PROVIDER_ID.length + 1)}`;

async function add(call: CommandCall, words: readonly string[]): Promise<void> {
  const { ctx, runtime } = call;
  const freeId = nextAccountId(runtime.accounts);
  let given = words;
  if (!words.length && ctx.hasUI) {
    const name = await ctx.ui.input(`Label for new account (${freeId})`, "e.g. Work (leave empty for default label)");
    if (name === undefined) return;
    given = [freeId, name.trim()].filter(Boolean);
  }
  const entry = newAccount(given, freeId);
  runtime.accounts.add(entry);
  runtime.accounts.find(entry.id)?.prepare();
  runtime.providers.sync();
  call.say(
    `Added ${entry.id} · ${entry.label}. Sign in with /login: Sign in with an account → ${loginEntry(entry)}; its models then appear in /model.`,
  );
}

function rename(call: CommandCall, [id, ...words]: readonly string[]): void {
  const name = words.join(" ");
  if (!id || !name) throw new UsageError("Usage: /agy accounts rename <id> <name|none>");
  const account = known(call, id);
  const label = /^(?:none|clear|default)$/i.test(name) ? account.id : name;
  call.runtime.accounts.rename(account, label);
  call.runtime.providers.sync();
  call.say(`Renamed ${account.id} label to "${label}".`);
}

async function remove(call: CommandCall, words: readonly string[]): Promise<void> {
  const { ctx, runtime } = call;
  const account = known(
    call,
    words.find((word) => !word.startsWith("--")),
  );
  const { id, label, home } = account;
  const discard = account.isManaged ? homeRemoval(home) : undefined;
  const question = `${id} (${label}) will be unregistered from /model and its ACP processes stopped.`;
  if (ctx.hasUI && !(await confirmChange(ctx, `Remove Antigravity account ${id}?`, question))) return;
  // While the question stood, another Pi may have removed the account, or given it another home.
  const current = runtime.accounts.find(id);
  if (current?.home !== home || current.label !== label)
    throw new UsageError("The account changed while removal was pending. Check /agy accounts and try again.");
  const moved = await leaveModelsOf(call, id);
  runtime.conversations.forgetAccount(id);
  await runtime.pool.disposeAccount(id);
  runtime.accounts.remove(account);
  runtime.providers.sync();
  sweepAcpLogs(runtime.accounts.ids);
  const data = await deleteHome(call, account, words.includes("--purge"), discard);
  const signIn = hasPiSignIn(id) ? "Its sign-in stays in Pi until /logout removes it." : "";
  call.say([`Removed ${id}.`, data, signIn, moved].filter(Boolean).join(" "));
}

/** Moves the session to a model of another account, when it is on one of this account. */
async function leaveModelsOf({ ctx, runtime }: CommandCall, accountId: string): Promise<string> {
  const current = ctx.model;
  if (current?.provider !== accountId) return "";
  const others = runtime.accounts.ids.filter((id) => id !== accountId);
  const wanted = [current.id, runtime.settings.get("model.default")];
  const model = modelOn(ctx.modelRegistry.getAvailable(), others, wanted);
  if (model && (await runtime.host.pi.setModel(model))) return `Switched model to ${model.provider}/${model.id}.`;
  return `Select another model with /model: ${accountId}/${current.id} is no longer available.`;
}

/** Deletes an account's home, with its Google sign-in and its conversations, only when the user says so. */
async function deleteHome(
  { ctx, runtime }: CommandCall,
  account: Account,
  isAgreed: boolean,
  discard: (() => boolean) | undefined,
): Promise<string> {
  const { id, home, isManaged } = account;
  if (!isManaged) return `Its custom home ${home} is kept; delete it yourself if it is no longer needed.`;
  if (!discard) return "";
  const question = `Remove ${home} (saved OAuth token and AGY conversations for ${id})?`;
  if (!isAgreed && !(ctx.hasUI && (await confirmChange(ctx, `Delete local data for ${id}?`, question))))
    return `Local credentials and conversations remain in ${home}.`;
  if (runtime.accounts.all.some((other) => other.home === home))
    return "An account now uses this home. Kept its credentials and conversations.";
  return discard() ? `Deleted ${home}.` : "The home changed. No local data was deleted.";
}
