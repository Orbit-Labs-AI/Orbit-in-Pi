import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import { KNOWN_ACP_COMMANDS, needsArgument, parsePromptCommand } from "../agy/commands.ts";
import type { AcpProfile } from "../agy/types.ts";
import type { PiHost } from "../host.ts";
import { UsageError } from "../kit/command/hub.ts";
import { errorMessage } from "../kit/text.ts";
import { modelOn } from "../models/choice.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import type { SettingsReader } from "../settings.ts";
import type { ActivityWidget } from "../transcript/widget.ts";

const SIGN_IN = "Run /login → Antigravity (AGY) · add account";

/** A command for AGY that waits for the run of another model to end. */
interface Queued {
  readonly prompt: string;
  readonly label: string;
  readonly model: Model<Api>;
}

interface AgyCommandOptions {
  readonly host: PiHost;
  readonly settings: SettingsReader;
  readonly accounts: Accounts;
  readonly widget: Pick<ActivityWidget, "showCommand">;
}

/** Sends AGY's own commands, such as /boost, as prompts to an Antigravity model. */
export class AgyCommands {
  readonly #options: AgyCommandOptions;
  readonly #offered = new Map<AcpProfile, ReadonlySet<string>>();
  readonly #queued = new Map<string, Queued[]>();

  constructor(options: AgyCommandOptions) {
    this.#options = options;
  }

  setOffered(profile: AcpProfile, names: readonly string[]): void {
    this.#offered.set(profile, new Set(names));
  }

  offers(profile: AcpProfile, name: string): boolean {
    return this.#offered.get(profile)?.has(name) ?? KNOWN_ACP_COMMANDS[profile].includes(name);
  }

  /** Runs a command such as `/boost <task>`, or `/plan /boost <task>`. While Pi is busy it waits its turn. */
  async run(prompt: string, ctx: ExtensionContext): Promise<void> {
    const { host, accounts } = this.#options;
    const label = this.#checked(prompt);
    if (accounts.has(ctx.model?.provider)) {
      if (ctx.isIdle()) this.#send({ prompt, label });
      else {
        host.pi.sendUserMessage(prompt, { expandPromptTemplates: false, deliverAs: "followUp" });
        host.session.notify(`Queued ${label} as follow-up.`);
      }
      return;
    }
    const model = this.#defaultModel(ctx);
    if (!model) throw new UsageError(`No Antigravity account is signed in. ${SIGN_IN} before running ${label}.`);
    if (ctx.isIdle()) await this.#switchAndSend({ prompt, label, model });
    else {
      const id = piSessionIdOf(ctx);
      this.#queued.set(id, [...(this.#queued.get(id) ?? []), { prompt, label, model }]);
      host.session.notify(
        `Deferred ${label}: will switch to ${model.provider}/${model.id} and run when the current turn ends.`,
      );
    }
  }

  /** Sends what waited for the session to be idle; false when nothing was sent. */
  async runNext(ctx: ExtensionContext): Promise<boolean> {
    const id = piSessionIdOf(ctx);
    const [next, ...rest] = this.#queued.get(id) ?? [];
    if (rest.length) this.#queued.set(id, rest);
    else this.#queued.delete(id);
    if (!next) return false;
    try {
      await this.#switchAndSend(next);
      return true;
    } catch (error) {
      this.#options.host.session.notify(errorMessage(error), "warning");
      return false;
    }
  }

  forget(piSessionId?: string): void {
    if (piSessionId === undefined) this.#queued.clear();
    else this.#queued.delete(piSessionId);
  }

  /** The command's name for the user. Throws when it lacks its argument, or AGY does not have it. */
  #checked(prompt: string): string {
    const command = parsePromptCommand(prompt);
    const name = command?.command ?? prompt;
    const label = command?.planned ? `/plan ${name}` : name;
    if (command && needsArgument(command) && !command.args) throw new UsageError(`Usage: ${label} <task>`);
    if (!this.offers("orchestration", name.slice(1)))
      throw new UsageError(
        `This AGY does not offer ${name} over ACP, so it would arrive as plain text. Update AGY (\`agy update\`) or check /agy commands.`,
      );
    return label;
  }

  async #switchAndSend({ model, ...command }: Queued): Promise<void> {
    const { host } = this.#options;
    const name = `${model.provider}/${model.id}`;
    if (!(await host.pi.setModel(model)))
      throw new UsageError(
        `Could not switch to ${name} for ${command.label}. Select an Antigravity model with /model.`,
      );
    host.session.notify(`Switched model to ${name} for ${command.label}.`);
    this.#send(command);
  }

  #send({ prompt, label }: Omit<Queued, "model">): void {
    const { host, widget } = this.#options;
    widget.showCommand(label.slice(1));
    host.pi.sendUserMessage(prompt, { expandPromptTemplates: false });
  }

  /** The model the settings name, on the first account that has it; else the first of any account. */
  #defaultModel({ modelRegistry }: ExtensionContext): Model<Api> | undefined {
    const { accounts, settings } = this.#options;
    return modelOn(modelRegistry.getAvailable(), accounts.ids, [settings.get("model.default")]);
  }
}
