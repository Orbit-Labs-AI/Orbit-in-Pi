import type { Tool } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { accountSessionKey } from "../accounts/account.ts";
import type { Accounts } from "../accounts/accounts.ts";
import type { McpBridge } from "../bridge/bridge.ts";
import { selectBridgeTools } from "../bridge/tools.ts";
import type { PiHost } from "../host.ts";
import type { AcpPool } from "../pool/pool.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { SettingsReader } from "../settings.ts";

/** Tools that only the model can call, never a codemode script: AGY gets a declaration of each beside codemode. */
export function modelOnlyTools({ pi }: PiHost): ReadonlySet<string> {
  try {
    return new Set(pi.getAllTools().flatMap(({ name, exposure }) => (exposure === "model-only" ? [name] : [])));
  } catch {
    // Pi has replaced the session.
    return new Set();
  }
}

function activeTools(pi: ExtensionAPI): Tool[] {
  const active = new Set(pi.getActiveTools());
  // SAFETY: the parameters are TypeBox schemas, which are the JSON schemas pi-ai's tools carry.
  return pi
    .getAllTools()
    .filter(({ name }) => active.has(name))
    .map(({ name, description, parameters }) => ({ name, description, parameters })) as Tool[];
}

export interface PrewarmOptions {
  readonly host: PiHost;
  readonly settings: SettingsReader;
  readonly accounts: Pick<Accounts, "has">;
  readonly bridge: Pick<McpBridge, "setSessionTools">;
  readonly pool: Pick<AcpPool, "prewarm" | "lastStrictPrompt">;
  readonly store: Pick<SessionStore, "get">;
}

/** Starts the process the session's first turn needs, so that the turn does not wait for it. */
export class Prewarm {
  readonly #options: PrewarmOptions;

  constructor(options: PrewarmOptions) {
    this.#options = options;
  }

  start(ctx: ExtensionContext): void {
    const { host, settings, accounts, bridge, pool, store } = this.#options;
    const accountId = ctx.model?.provider;
    if (!accounts.has(accountId) || settings.get("acp.profile") === "orchestration") return;
    const tools = selectBridgeTools(activeTools(host.pi), settings.get("tools.codemodeOnly"), modelOnlyTools(host));
    // A carrier without tools would be the wrong one for the turn.
    if (!tools.definitions.length) return;
    const piSessionId = piSessionIdOf(ctx);
    bridge.setSessionTools(piSessionId, tools);
    // The prompt at a session's start lacks what comes with the first turn, so until then only the process is started.
    const last = pool.lastStrictPrompt(accountId);
    const isNew = !store.get(accountSessionKey(piSessionId, accountId))?.strictSessionId;
    const prompt = last ?? { systemPrompt: ctx.getSystemPrompt(), bridgeTools: tools.definitions };
    void pool.prewarm(accountId, ctx.cwd, prompt, last !== undefined && isNew);
  }
}
