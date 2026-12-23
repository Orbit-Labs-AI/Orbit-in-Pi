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
  #channels: readonly Channel[] = [];

  constructor(pi: Registrar, agentDir: string, auth: AuthFile, settings: Settings) {
    super(pi, agentDir, { title: "the account channels", standalone: "model-accounts.ts" });
    this.#settings = settings;
    this.#auth = auth;
    this.#book = new AccountBook(settings);
    this.#catalogs = new Catalogs(agentDir, (base) => this.#siblings(base));
    this.#watcher = new AuthWatcher(auth.path, () => void this.apply());
    this.notes = takeOverAccounts(agentDir, this.#book, settings);
  }

  override get problems(): readonly string[] {
    return [...this.#book.warnings, ...this.#conflicts, ...this.#unsaved, ...super.problems];
  }

  find(id: string | undefined): Channel | undefined {
    return this.#book.accounts.channels.find((channel) => channel.id === id);
  }

  async start(): Promise<void> {
    // Even disabled channels can be listed for uninstall; built-in slots are never ours.
    if (!this.enabled) {
      if (this.#book.accounts.channels.length) this.#builtins ??= await loadBuiltins();
      return;
    }
    this.#watcher.start();
    await this.apply();
  }

  override dispose(): void {
    super.dispose();
    this.#watcher.dispose();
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

  protected async wanted(): Promise<readonly Registration[]> {
    const builtins = (this.#builtins ??= await loadBuiltins());
    const signIns = this.#auth.signIns();
    this.#save(signIns, builtins);
    const { channels: stored, labels } = this.#book.accounts;
    this.#conflicts = [];
    const channels = stored.filter((channel) => {
      const issue = this.#problem(channel);
      if (issue) this.#conflicts.push(issue);
      return !issue;
    });
    this.#channels = orderChannels([...channels, ...nextChannels({ channels, labels }, signIns, builtins)]);
    // Of the saved ones only: an entry nobody signed in to must not move other accounts down.
    const ranks = channelRanks(channels, (base) => signIns.has(base));
    const names = Object.entries(labels).filter(([id]) => builtins.has(id));
    return [
      ...(await Promise.all(
        this.#channels.map((channel) => this.#registration(channel, builtins, ranks.get(channel.id) ?? 0)),
      )),
      ...names.map(([id, name]) => ({
        id,
        title: `The name of ${id}`,
        signature: name,
        register: (pi: Registrar) => pi.registerProvider(id, { name }),
      })),
    ];
  }

  async #registration(channel: Channel, builtins: Builtins, rank: number): Promise<Registration> {
    const title = `Account channel ${channel.id}`;
    const base = builtins.get(channel.base);
    if (!base) throw new Error(`Unknown base: ${channel.base}`);
    const name = `${this.#book.accounts.labels[base.id] ?? base.name} · ${channel.account}`;
    const alias = new Alias(channel.id, base.id, () => this.#siblings(base.id));
    const catalog = await this.#catalogs.open(base, alias);
    const signedIn = (): void => this.#watcher.expect();
    return {
      id: channel.id,
      title,
      signature: JSON.stringify([channel, name, rank]),
      register: (pi) => pi.registerProvider(mirrorProvider(base, { channel, name, rank, alias, catalog, signedIn })),
    };
  }

  #siblings(base: string): readonly string[] {
    return this.#channels.filter((channel) => channel.base === base).map(({ id }) => id);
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
