import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AuthFile, SignIns } from "../host/auth-file.ts";
import { AuthWatcher } from "../host/auth-watcher.ts";
import { ProviderFeature, type Registrar, type Registration } from "../host/provider-feature.ts";
import { PROVIDER_ID } from "../identity.ts";
import { errorMessage } from "../kit/text.ts";
import type { Settings } from "../settings.ts";
import { AccountBook } from "./account-book.ts";
import { Alias } from "./alias.ts";
import { loadBuiltins, type Builtins } from "./builtins.ts";
import { Catalogs } from "./catalog.ts";
import { channelRanks, orderChannels, type Channel } from "./channel.ts";
import { mirrorProvider } from "./mirror.ts";
import { nextChannels, unsavedChannels, takesAccounts } from "./offers.ts";
import { takeOverAccounts } from "./takeover.ts";

export class Accounts extends ProviderFeature {
  /** What moved here from where accounts were kept before. */
  readonly notes: readonly string[];
  readonly #settings: Settings;
  readonly #auth: AuthFile;
  readonly #book: AccountBook;
  readonly #catalogs: Catalogs;
  readonly #watcher: AuthWatcher;
  readonly #unsaved: string[] = [];
  #builtins: Builtins | undefined;
  #conflicts: string[] = [];
  readonly #siblings = new Map<string, string[]>();
  readonly #lifetime = new AbortController();
  #registry: Pick<ExtensionContext["modelRegistry"], "refresh"> | undefined;
  #signIns: SignIns | undefined;

  constructor(pi: Registrar, agentDir: string, auth: AuthFile, settings: Settings) {
    super(pi, agentDir, { title: "the account channels", standalone: "model-accounts.ts" });
    this.#settings = settings;
    this.#auth = auth;
    this.#book = new AccountBook(settings);
    this.#catalogs = new Catalogs(agentDir, (base) => this.#siblings.get(base) ?? []);
    this.#watcher = new AuthWatcher(auth.path, () => void this.apply());
    this.notes = takeOverAccounts(agentDir, this.#book, settings);
  }

  override get problems(): readonly string[] {
    return [...this.#book.warnings, ...this.#conflicts, ...this.#unsaved, ...super.problems];
  }

  find(id: string | undefined): Channel | undefined {
    return this.#book.accounts.channels.find((channel) => channel.id === id);
  }

  async start(registry: Pick<ExtensionContext["modelRegistry"], "refresh">): Promise<void> {
    // Even disabled channels can be listed for uninstall; built-in slots are never ours.
    if (!this.enabled) {
      if (this.#book.accounts.channels.length) this.#builtins ??= await loadBuiltins();
      return;
    }
    this.#registry = registry;
    this.#watcher.start();
    await this.apply();
  }

  override dispose(): void {
    super.dispose();
    this.#watcher.dispose();
    this.#lifetime.abort();
  }

  protected get ids(): readonly string[] {
    return this.#book.accounts.channels.filter((channel) => !this.#problem(channel)).map(({ id }) => id);
  }

  #problem(channel: Channel): string | undefined {
    const { id, base, auth } = channel;
    if (id === PROVIDER_ID || this.#builtins?.has(id))
      return `Skipped account channel ${id}: that provider ID is already in use.`;
    const provider = this.#builtins?.get(base);
    const prefix = `Account channel ${id} could not be registered: ${base}`;
    if (!provider) return `${prefix} is not a built-in provider`;
    if (!takesAccounts(provider, channel))
      return `${prefix} has no ${auth === "oauth" ? "subscription" : "API key"} login`;
    return undefined;
  }

  protected get enabled(): boolean {
    return this.#settings.get("accounts.enabled");
  }

  protected async wanted(): Promise<readonly Registration[] | undefined> {
    const builtins = (this.#builtins ??= await loadBuiltins());
    const signIns = this.#auth.signIns();
    const before = this.#signIns;
    const changed = before
      ? [...new Set([...before.keys(), ...signIns.keys()])].filter((id) => before.get(id) !== signIns.get(id))
      : [];
    if (before && !changed.length && this.active && !super.problems.length) return;
    this.#save(signIns, builtins);
    const { channels: stored, labels } = this.#book.accounts;
    this.#conflicts = [];
    const channels = stored.filter((channel) => {
      const issue = this.#problem(channel);
      if (issue) this.#conflicts.push(issue);
      return !issue;
    });
    const ordered = orderChannels([...channels, ...nextChannels({ channels, labels }, signIns, builtins)]);
    this.#siblings.clear();
    for (const [base, group] of Map.groupBy(ordered, (channel) => channel.base))
      this.#siblings.set(
        base,
        group.map(({ id }) => id),
      );
    // Of the saved ones only: an entry nobody signed in to must not move other accounts down.
    const ranks = channelRanks(channels, (base) => signIns.has(base));
    const names = Object.entries(labels).filter(([id]) => builtins.has(id));
    const registrations = [
      ...ordered.map((channel) => this.#registration(channel, builtins, ranks.get(channel.id) ?? 0)),
      ...names.map(([id, name]) => ({
        id,
        title: `The name of ${id}`,
        signature: name,
        register: (pi: Registrar) => pi.registerProvider(id, { name }),
      })),
    ];
    // Registering or withdrawing a provider already refreshes Pi's entire selector snapshot.
    if (this.unchanged(registrations)) {
      const saved = new Set(channels.map(({ id }) => id));
      const providers = changed.filter((id) => builtins.has(id) || saved.has(id));
      if (providers.length) await this.#refresh(providers);
    } else await this.#catalogs.restore();
    this.#signIns = signIns;
    return registrations;
  }

  async #refresh(providers: string[]): Promise<void> {
    const { signal } = this.#lifetime;
    if (!this.#registry || signal.aborted) return;
    const { errors } = await this.#registry.refresh({ providers, allowNetwork: false, signal });
    for (const [id, error] of errors) this.#conflicts.push(`Could not refresh ${id}: ${errorMessage(error)}`);
  }

  #registration(channel: Channel, builtins: Builtins, rank: number): Registration {
    const title = `Account channel ${channel.id}`;
    const base = builtins.get(channel.base);
    if (!base) throw new Error(`Unknown base: ${channel.base}`);
    const name = `${this.#book.accounts.labels[base.id] ?? base.name} · ${channel.account}`;
    const alias = new Alias(channel.id, base.id, () => this.#siblings.get(base.id) ?? []);
    const catalog = this.#catalogs.open(base, alias);
    const isTaken = (): boolean => this.#auth.signIns().has(channel.id);
    const signIn = (): (() => void) => {
      const wasTaken = isTaken();
      return () => {
        if (!wasTaken && isTaken())
          throw new Error("another Pi signed in to this account meanwhile. Open /login again to add the next one.");
        this.#watcher.expect();
      };
    };
    return {
      id: channel.id,
      title,
      signature: JSON.stringify([channel, name, rank]),
      register: (pi) => pi.registerProvider(mirrorProvider(base, { channel, name, rank, alias, catalog, signIn })),
    };
  }

  #save(signIns: SignIns, builtins: Builtins): void {
    const fresh = unsavedChannels(this.#book.accounts, signIns, builtins);
    if (!fresh.length) return;
    try {
      this.#book.add({ channels: fresh, labels: {} });
    } catch (error) {
      this.#unsaved.push(
        `Could not save the new accounts ${fresh.map(({ id }) => id).join(", ")}: ${errorMessage(error)}`,
      );
    }
  }
}
