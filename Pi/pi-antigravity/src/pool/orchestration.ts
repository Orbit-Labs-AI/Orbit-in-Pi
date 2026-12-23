import type { Account } from "../accounts/account.ts";
import type { AcpConnection } from "../acp/connection.ts";
import { orchestrationArguments } from "../carrier/launch.ts";
import { entryFor } from "../values.ts";
import { statusOf, type Launcher, type ProfileProcesses } from "./launcher.ts";
import type { ProcessStatus } from "./types.ts";

/** Between turns an older process may run a Swarm or a Boost, which would end with it: so long it must be quiet. */
const QUIET_MS = 120_000;

interface Running {
  readonly connection: AcpConnection;
  readonly launch: string;
  readonly home: string;
}

/** The `agy acp` process with AGY's own orchestration, one per account. */
export class OrchestrationProcesses implements ProfileProcesses {
  readonly #launcher: Launcher;
  readonly #quietMs: number;
  readonly #hasTurn: (accountId: string) => boolean;
  readonly #running = new Map<string, Running>();
  readonly #starting = new Map<string, Promise<AcpConnection>>();

  constructor(launcher: Launcher, hasTurn: (accountId: string) => boolean, quietMs = QUIET_MS) {
    this.#launcher = launcher;
    this.#hasTurn = hasTurn;
    this.#quietMs = quietMs;
  }

  async get(account: Account, cwd: string): Promise<AcpConnection> {
    const running = this.#running.get(account.id);
    if (running?.connection.alive && this.#serves(running, account)) return running.connection;
    return entryFor(this.#starting, account.id, () =>
      this.#start(account, cwd).finally(() => this.#starting.delete(account.id)),
    );
  }

  /** Whether an account's process is at work: a turn runs, or it reported something a moment ago, as a Swarm does. */
  isBusy(accountId: string): boolean {
    const connection = this.#alive(accountId);
    return Boolean(connection) && (this.#hasTurn(accountId) || (connection?.quietMs ?? 0) < this.#quietMs);
  }

  holder(accountId: string, conversationId: string): AcpConnection | undefined {
    const connection = this.#alive(accountId);
    return connection?.has(conversationId) ? connection : undefined;
  }

  status(accountId: string): ProcessStatus {
    const connection = this.#alive(accountId);
    return statusOf(connection ? [connection] : []);
  }

  async stop(accountId?: string): Promise<void> {
    const stopped = [...this.#running].filter(([id]) => accountId === undefined || id === accountId);
    for (const [id, { connection }] of stopped) {
      this.#running.delete(id);
      connection.kill();
    }
    await Promise.all(stopped.map(([, { connection }]) => connection.exited));
  }

  #alive(accountId: string): AcpConnection | undefined {
    const connection = this.#running.get(accountId)?.connection;
    return connection?.alive ? connection : undefined;
  }

  /** One of an earlier agy goes on while it works; one with another home would use another sign-in. */
  #serves({ launch, home }: Running, account: Account): boolean {
    return launch === this.#launcher.identity(account) || (home === account.home && this.isBusy(account.id));
  }

  async #start(account: Account, cwd: string): Promise<AcpConnection> {
    void this.stop(account.id);
    // Read before the start: an update that lands meanwhile must not be credited to this process.
    const launch = this.#launcher.identity(account);
    const connection = await this.#launcher.launch(account, {
      profile: "orchestration",
      cwd,
      arguments: orchestrationArguments,
      onEnd: () => {
        if (!this.#alive(account.id)) this.#running.delete(account.id);
      },
    });
    this.#running.set(account.id, { connection, launch, home: account.home });
    return connection;
  }
}
