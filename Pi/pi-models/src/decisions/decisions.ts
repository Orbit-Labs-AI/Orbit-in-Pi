import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AuthFile } from "../host/auth-file.ts";
import { ProviderFeature, type Registrar, type Registration } from "../host/provider-feature.ts";
import { parseSlotPatterns } from "../host/slot-patterns.ts";
import { PROVIDER_ID } from "../identity.ts";
import type { Settings } from "../settings.ts";
import { KeyPool } from "./key-pool.ts";
import { decisionsProvider } from "./provider.ts";

const TITLE = "Gemini Decision 1";

export class Decisions extends ProviderFeature {
  protected readonly ids = [PROVIDER_ID];
  readonly #settings: Settings;
  readonly #pool: KeyPool;
  #registry: Pick<ExtensionContext["modelRegistry"], "getApiKeyForProvider"> | undefined;

  constructor(pi: Registrar, agentDir: string, auth: AuthFile, settings: Settings) {
    super(pi, agentDir, { title: TITLE, standalone: "google-decisions.ts" });
    this.#settings = settings;
    this.#pool = new KeyPool(auth, {
      own: PROVIDER_ID,
      fallback: "google",
      patterns: () => parseSlotPatterns(settings.get("decisions.slots")),
    });
  }

  /** From here on Pi can run the commands that some slots hold instead of a key. */
  async attach(registry: ExtensionContext["modelRegistry"]): Promise<void> {
    this.#registry = registry;
    await this.#resolveCommands();
  }

  protected get enabled(): boolean {
    return this.#settings.get("decisions.enabled");
  }

  protected wanted(): Registration[] {
    const timeoutMs = (): number => this.#settings.get("decisions.timeoutSec") * 1000;
    const provider = decisionsProvider(this.#pool, timeoutMs, (ownKey) => this.#resolveCommands(ownKey));
    return [{ id: PROVIDER_ID, title: TITLE, signature: "", register: (pi) => pi.registerProvider(provider) }];
  }

  /** A provider that is off runs none of the user's commands. */
  async #resolveCommands(ownKey?: string): Promise<void> {
    const registry = this.#registry;
    if (!registry || !this.active) return;
    await this.#pool.resolveCommands((slot) => registry.getApiKeyForProvider(slot), ownKey);
  }
}
