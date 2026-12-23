import type { Account } from "../accounts/account.ts";
import type { AcpConnection, SessionSetup } from "../acp/connection.ts";
import type { McpEndpointInfo, McpToolDefinition } from "../bridge/types.ts";
import { carrierHash } from "../carrier/agent.ts";
import { CarrierHome } from "../carrier/home.ts";
import { strictArguments } from "../carrier/launch.ts";
import { entryFor } from "../values.ts";
import { AgyUpdateRequiredError } from "./errors.ts";
import { statusOf, type Launcher, type ProfileProcesses } from "./launcher.ts";
import type { ProcessStatus } from "./types.ts";

/** Carriers kept warm for an account; idle ones beyond this are stopped, the least recently used first. */
const MAX_CARRIERS = 3;

interface CarrierRequest {
  readonly account: Account;
  readonly cwd: string;
  readonly endpoint: McpEndpointInfo | null;
  readonly tools?: readonly McpToolDefinition[];
}

/** A running carrier with the home it was started in, and a conversation opened ahead for the next turn. */
export class StrictCarrier {
  readonly accountId: string;
  readonly launch: string;
  readonly connection: AcpConnection;
  /** Whether a turn has run on it; one that was only started ahead may turn out to be the wrong one. */
  served = false;
  turns = 0;
  lastUsedAt = Date.now();
  readonly #home: CarrierHome;
  #standby: Promise<{ id: string; cwd: string } | undefined> | undefined;

  constructor(accountId: string, launch: string, connection: AcpConnection, home: CarrierHome) {
    this.accountId = accountId;
    this.launch = launch;
    this.connection = connection;
    this.#home = home;
    void connection.exited.then(() => home.remove());
  }

  get idle(): boolean {
    return this.turns === 0;
  }

  /** Opens a conversation ahead of the first turn, unless AGY has booted already. */
  async openStandby(setup: SessionSetup): Promise<void> {
    if (this.#standby || this.connection.openSessions) return;
    this.#standby = this.connection.newSession(setup).then(
      (id) => ({ id, cwd: setup.cwd }),
      () => undefined,
    );
    await this.#standby;
  }

  /** The conversation opened ahead, when it is for this folder; one for another folder is closed. */
  async takeStandby(cwd: string): Promise<string | undefined> {
    const waiting = this.#standby;
    this.#standby = undefined;
    const standby = await waiting;
    if (!standby || !this.connection.has(standby.id)) return undefined;
    if (standby.cwd === cwd) return standby.id;
    void this.connection.closeSession(standby.id).catch(() => undefined);
    return undefined;
  }

  stop(): void {
    this.connection.kill();
    this.#home.remove();
  }
}

/** The codemode-only carriers: one per account and tool catalog, whatever the prompt is. */
export class StrictCarriers implements ProfileProcesses {
  readonly #launcher: Launcher;
  readonly #homes: string | undefined;
  readonly #carriers = new Map<string, StrictCarrier>();
  readonly #starting = new Map<string, Promise<StrictCarrier>>();

  constructor(launcher: Launcher, homesDir?: string) {
    this.#launcher = launcher;
    this.#homes = homesDir;
  }

  async get(request: CarrierRequest): Promise<StrictCarrier> {
    const { account, endpoint, tools } = request;
    const launch = this.#launcher.identity(account);
    // One that is busy goes after its turn, and the next turn opens its conversation on a new one.
    this.#stopWhere((carrier) => carrier.accountId === account.id && carrier.launch !== launch && carrier.idle);
    const server = endpoint ? `${endpoint.url}|${endpoint.token}` : "no-mcp";
    const key = [account.id, carrierHash(tools), server, launch].join("|");
    const running = this.#carriers.get(key);
    if (running?.connection.alive) {
      running.lastUsedAt = Date.now();
      return running;
    }
    return entryFor(this.#starting, key, () =>
      this.#start(key, launch, request).finally(() => this.#starting.delete(key)),
    );
  }

  latest(accountId: string): StrictCarrier | undefined {
    return this.#of(accountId).sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0];
  }

  /** A turn runs on this carrier, so those started ahead for the account were not the right ones. */
  markServed(carrier: StrictCarrier): void {
    carrier.served = true;
    this.#stopWhere((other) => other.accountId === carrier.accountId && !other.served && other.idle);
  }

  isCurrent(carrier: StrictCarrier): boolean {
    return carrier.connection.alive && [...this.#carriers.values()].includes(carrier);
  }

  holder(accountId: string, conversationId: string): AcpConnection | undefined {
    return this.#of(accountId).find(({ connection }) => connection.has(conversationId))?.connection;
  }

  status(accountId: string): ProcessStatus {
    const carriers = this.#of(accountId).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    return statusOf(carriers.map(({ connection }) => connection));
  }

  async stop(accountId?: string): Promise<void> {
    const stopped = this.#stopWhere((carrier) => accountId === undefined || carrier.accountId === accountId);
    await Promise.all(stopped.map(({ connection }) => connection.exited));
  }

  #of(accountId: string): StrictCarrier[] {
    return [...this.#carriers.values()].filter(
      (carrier) => carrier.accountId === accountId && carrier.connection.alive,
    );
  }

  async #start(key: string, launch: string, request: CarrierRequest): Promise<StrictCarrier> {
    const { account, cwd } = request;
    const home = new CarrierHome(request, this.#homes);
    let connection: AcpConnection;
    try {
      connection = await this.#launcher.launch(account, {
        profile: "strict",
        cwd,
        arguments: (logFile) => strictArguments(home, logFile),
        onEnd: () => this.#carriers.delete(key),
      });
    } catch (error) {
      home.remove();
      throw error;
    }
    const carrier = new StrictCarrier(account.id, launch, connection, home);
    if (!connection.appendsSystemPrompt) {
      carrier.stop();
      throw new AgyUpdateRequiredError(connection.serverVersion);
    }
    this.#carriers.set(key, carrier);
    this.#makeRoom(carrier);
    return carrier;
  }

  #makeRoom(newest: StrictCarrier): void {
    const carriers = this.#of(newest.accountId);
    const idle = carriers.filter((carrier) => carrier !== newest && carrier.idle);
    const surplus = idle
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
      .slice(0, Math.max(0, carriers.length - MAX_CARRIERS));
    this.#stopWhere((carrier) => surplus.includes(carrier));
  }

  #stopWhere(matches: (carrier: StrictCarrier) => boolean): StrictCarrier[] {
    const stopped = [...this.#carriers].filter(([, carrier]) => matches(carrier));
    for (const [key, carrier] of stopped) {
      this.#carriers.delete(key);
      carrier.stop();
    }
    return stopped.map(([, carrier]) => carrier);
  }
}
