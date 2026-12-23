import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";
import type { AgyCli } from "../agy/cli.ts";
import { PROVIDER_API } from "../identity.ts";
import { lazy } from "../kit/lazy.ts";
import type { ModelCatalog } from "../models/catalog.ts";
import { toProviderModels } from "../models/provider-models.ts";
import { Timer } from "../system/timer.ts";
import type { Account } from "./account.ts";
import type { Accounts } from "./accounts.ts";
import { hasPiSignIn, loginEntry, nextAccountId, PROVIDER_NAME, piSignIns } from "./pi-sign-ins.ts";

const signInModule = lazy(() => import("./oauth.ts"));

type OAuth = NonNullable<ProviderConfig["oauth"]>;
type StreamSimple = NonNullable<ProviderConfig["streamSimple"]>;
type RefreshContext = Parameters<NonNullable<ProviderConfig["refreshModels"]>>[0];
type ProviderApi = Pick<ExtensionAPI, "registerProvider" | "unregisterProvider">;

interface ProviderOptions {
  readonly accounts: Accounts;
  readonly catalog: ModelCatalog;
  readonly cli: AgyCli;
  readonly stream: StreamSimple;
  /** Pi's API; every session has its own. */
  readonly pi: () => ProviderApi;
  /** Ends what still runs with the sign-in an account had. */
  readonly endProcesses: (accountId: string) => Promise<void>;
  readonly notify: (message: string) => void;
}

/** The accounts as providers of Pi: each signs in through /login, and one more entry there adds the next account. */
export class AccountProviders {
  readonly #options: ProviderOptions;
  #pi: ProviderApi | undefined;
  #registered = new Set<string>();
  /** The accounts Pi had a sign-in for when it was last looked at. */
  readonly #signedIn = new Set<string>();
  /** Sign-outs that still run: a sign-in that did not wait for them would lose its token to them. */
  readonly #leaving = new Map<string, Promise<void>>();

  constructor(options: ProviderOptions) {
    this.#options = options;
  }

  /** Registers every account there is now, and drops those that are gone. */
  sync(): void {
    const { accounts } = this.#options;
    const pi = this.#options.pi();
    if (pi !== this.#pi) this.#registered = new Set();
    this.#pi = pi;
    const configs = new Map(accounts.all.map((account) => [account.id, this.#config(account)]));
    const next = accounts.draft({ id: nextAccountId(accounts), label: "" });
    configs.set(next.id, this.#addAccountConfig(next));
    for (const id of this.#registered) if (!configs.has(id)) pi.unregisterProvider(id);
    for (const [id, config] of configs) pi.registerProvider(id, config);
    this.#registered = new Set(configs.keys());
  }

  /** Takes every model of the package out of Pi at once; else they would stay until Pi restarts. */
  unregister(): void {
    const pi = this.#options.pi();
    for (const id of this.#registered) pi.unregisterProvider(id);
    this.#registered.clear();
  }

  #config(account: Account): ProviderConfig {
    const { catalog } = this.#options;
    if (hasPiSignIn(account.id)) this.#signedIn.add(account.id);
    return {
      ...this.#common(),
      name: loginEntry(account),
      oauth: this.#oauth(account, false),
      models: toProviderModels(catalog.entries, account),
      refreshModels: async (context) => {
        this.#noticeSignOut(account, context);
        return toProviderModels(await catalog.refresh(context), account);
      },
    };
  }

  /** It has no models until its sign-in makes it an account. */
  #addAccountConfig(next: Account): ProviderConfig {
    return {
      ...this.#common(),
      name: `${PROVIDER_NAME} · add account`,
      oauth: this.#oauth(next, true),
      models: [],
      refreshModels: () => Promise.resolve([]),
    };
  }

  #common(): Pick<ProviderConfig, "api" | "baseUrl" | "streamSimple"> {
    return { api: PROVIDER_API, baseUrl: "antigravity://acp", streamSimple: this.#options.stream };
  }

  /** Pi's /login. agy keeps the sign-in itself, in the account's home; Pi gets only a mark that there is one. */
  #oauth(account: Account, isNew: boolean): OAuth {
    const { accounts, cli, endProcesses } = this.#options;
    return {
      name: PROVIDER_NAME,
      isSubscription: true,
      login: async (callbacks) => {
        try {
          await this.#leaving.get(account.id);
          const { addAccount, signInAccount } = await signInModule();
          const email = await (isNew
            ? addAccount(account, accounts, cli, callbacks)
            : signInAccount(account, cli, callbacks));
          void endProcesses(account.id);
          return { access: "agy", refresh: "agy", expires: Number.MAX_SAFE_INTEGER, ...(email ? { email } : {}) };
        } finally {
          // Pi stores the sign-in right after this, and the next free id depends on what is stored. By then Pi may have
          // replaced the session, and the next one registers the accounts itself.
          new Timer().after(0, () => this.sync());
        }
      },
      refreshToken: (credentials) => Promise.resolve(credentials),
      getApiKey: () => "not-used",
    };
  }

  /** Pi tells of a /logout in no other way than by asking for the models again without a credential. */
  #noticeSignOut(account: Account, { credential }: RefreshContext): void {
    const { id } = account;
    if (credential) this.#signedIn.add(id);
    // Only when auth.json can be read and does not have it: what follows deletes the account's Google sign-in.
    else if (this.#signedIn.has(id) && piSignIns()?.has(id) === false) {
      this.#signedIn.delete(id);
      const work = this.#signOut(account).finally(() => this.#leaving.delete(id));
      this.#leaving.set(id, work);
    }
  }

  async #signOut(account: Account): Promise<void> {
    const { cli, endProcesses, notify } = this.#options;
    await endProcesses(account.id);
    const { signOutAccount } = await signInModule();
    notify(await signOutAccount(account, cli));
  }
}
