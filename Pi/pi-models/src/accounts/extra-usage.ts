import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SessionUi } from "../kit/session-ui.ts";
import type { Channel } from "./channel.ts";

type KeyLookup = Pick<ExtensionContext["modelRegistry"], "getApiKeyForProvider">;

const warning = (id: string): string =>
  `Anthropic subscription auth is active on ${id}. Third-party harness usage draws from extra usage and is billed per token, not your Claude plan limits. Manage extra usage at https://claude.ai/settings/usage. Disable this warning in /settings (warnings.anthropicExtraUsage).`;

/** Pi's warning that a Claude subscription pays extra here. Pi gives it for its own provider only, once. */
export class ExtraUsageWarning {
  readonly #pi: Pick<ExtensionAPI, "getSettings">;
  readonly #ui: SessionUi;
  #given = false;

  constructor(pi: Pick<ExtensionAPI, "getSettings">, ui: SessionUi) {
    this.#pi = pi;
    this.#ui = ui;
  }

  async check(channel: Channel, registry: KeyLookup): Promise<void> {
    if (this.#given || this.#pi.getSettings().warnings?.anthropicExtraUsage === false) return;
    // A subscription's token can be stored as an API key, too.
    const paysExtra =
      channel.auth === "oauth" || (await registry.getApiKeyForProvider(channel.id))?.startsWith("sk-ant-oat");
    if (!paysExtra || this.#given) return;
    this.#given = true;
    this.#ui.notify(warning(channel.id), "warning");
  }
}
