import type { Account } from "../accounts/account.ts";
import { AcpConnection } from "../acp/connection.ts";
import type { ConversationListener } from "../acp/types.ts";
import type { AgyCli } from "../agy/cli.ts";
import type { AcpProfile } from "../agy/types.ts";
import type { SettingsReader } from "../settings.ts";
import { acpLogFile } from "./logs.ts";
import type { ProcessStatus } from "./types.ts";

/** The agy processes of one profile, for every account. */
export interface ProfileProcesses {
  holder(accountId: string, conversationId: string): AcpConnection | undefined;
  status(accountId: string): ProcessStatus;
  stop(accountId?: string): Promise<void>;
}

interface LaunchOptions {
  readonly profile: AcpProfile;
  readonly cwd: string;
  arguments(logFile: string): string[];
  onEnd(): void;
}

export class Launcher {
  readonly #settings: SettingsReader;
  readonly #cli: AgyCli;
  readonly #listener: ConversationListener;
  /** Processes AGY has not answered on yet. */
  readonly #starting = new Set<AcpConnection>();
  #closed = false;

  constructor(settings: SettingsReader, cli: AgyCli, listener: ConversationListener) {
    this.#settings = settings;
    this.#cli = cli;
    this.#listener = listener;
  }

  /** Another home has another sign-in, and a process from before an `agy update` still runs the release of then. */
  identity(account: Account): string {
    return `${account.home}|${this.#cli.fingerprint}`;
  }

  stop(accountId?: string): void {
    for (const connection of this.#starting)
      if (accountId === undefined || connection.accountId === accountId) connection.kill();
  }

  close(): void {
    this.#closed = true;
    this.stop();
  }

  /** Resolves once AGY has answered; a process that does not get there is ended. */
  async launch(account: Account, { profile, cwd, arguments: args, onEnd }: LaunchOptions): Promise<AcpConnection> {
    if (this.#closed) throw new Error("AcpPool has been disposed");
    account.prepare();
    const connection = new AcpConnection({
      profile,
      accountId: account.id,
      command: {
        binary: this.#cli.binary,
        args: args(acpLogFile(profile, account.id)),
        cwd,
        env: account.environment(),
      },
      timeoutMs: () => this.#settings.get("acp.sessionTimeoutMs"),
      listener: this.#listener,
      onEnd,
    });
    this.#starting.add(connection);
    try {
      await connection.start();
      return connection;
    } catch (error) {
      connection.kill();
      throw error;
    } finally {
      this.#starting.delete(connection);
    }
  }
}

export function statusOf(connections: readonly AcpConnection[]): ProcessStatus {
  const alive = connections.filter((connection) => connection.alive);
  const latest = alive[0];
  return {
    alive: alive.length > 0,
    sessions: alive.reduce((sum, { openSessions }) => sum + openSessions, 0),
    ...(latest?.pid === undefined ? {} : { pid: latest.pid }),
    ...(latest ? { capabilities: latest.capabilities } : {}),
  };
}
