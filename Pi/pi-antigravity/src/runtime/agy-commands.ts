import type { Api, ImageContent, Model } from "@earendil-works/pi-ai";
import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import type { AcpAvailableCommand } from "../acp/types.ts";
import { needsArgument, notOffered, offerText, parsePromptCommand } from "../agy/commands.ts";
import type { PiHost } from "../host.ts";
import { UsageError } from "../kit/command/hub.ts";
import { errorMessage } from "../kit/text.ts";
import { modelOn } from "../models/choice.ts";
import type { AcpPool } from "../pool/pool.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import { conversationRef } from "../sessions/binding.ts";
import type { SettingsReader } from "../settings.ts";
import type { ActivityWidget } from "../transcript/widget.ts";
import type { Conversations } from "./conversations.ts";

const NO_ACCOUNT = "No Antigravity account is signed in. Run /login → Antigravity (AGY) · add account";

/** A waiting command or answer belongs to the account and model it started on. */
export async function selectModel(
  host: PiHost,
  ctx: ExtensionContext,
  model: Model<Api>,
  label: string,
): Promise<void> {
  if (ctx.model?.provider === model.provider && ctx.model.id === model.id) return;
  const name = `${model.provider}/${model.id}`;
  if (!(await host.pi.setModel(model)))
    throw new UsageError(`Could not switch to ${name} for ${label}. Select an Antigravity model with /model.`);
  host.session.notify(`Switched model to ${name} for ${label}.`);
}

interface Command {
  readonly prompt: string;
  readonly images: readonly ImageContent[];
  readonly label: string;
  /** Any other provider's model would take it for text. */
  readonly model: Model<Api>;
}

interface Waiting extends Command {
  /** The user gave it after Escape, while the run they had stopped was still ending. */
  readonly isAfterStop: boolean;
}

interface AgyCommandOptions {
  readonly host: PiHost;
  readonly settings: SettingsReader;
  readonly accounts: Accounts;
  readonly conversations: Pick<Conversations, "current">;
  readonly pool: Pick<AcpPool, "commands" | "commandsOf">;
  readonly widget: Pick<ActivityWidget, "showCommand">;
}

/** Sends AGY's own commands, such as /boost, as prompts to an Antigravity model: one at a time, each alone. */
export class AgyCommands {
  readonly #options: AgyCommandOptions;
  readonly #waiting = new Map<string, readonly Waiting[]>();

  constructor(options: AgyCommandOptions) {
    this.#options = options;
  }

  /** What AGY offers this session in its own profile. Asking costs no turn, but AGY's process has to run for it. */
  async offered(ctx: ExtensionContext): Promise<AcpAvailableCommand[]> {
    const model = this.#modelFor(ctx);
    if (!model) throw new UsageError(`${NO_ACCOUNT}.`);
    const listed =
      this.#known(piSessionIdOf(ctx), model.provider) ?? (await this.#options.pool.commands(model.provider, ctx.cwd));
    if (!listed) throw new UsageError("AGY did not send its command list. You can still try /agy run <command>.");
    // A skill that is in two places is listed twice; the first is the one AGY runs.
    const byName = new Map(listed.toReversed().map((command) => [command.name, command]));
    return [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
      .map((command) =>
        command.input?.hint
          ? { ...command, description: [command.input.hint, command.description].filter(Boolean).join(" · ") }
          : command,
      );
  }

  /** Runs a command such as `/boost <task>`, or `/plan /boost <task>`. While Pi is busy it waits. */
  async run(
    prompt: string,
    ctx: ExtensionContext & Partial<Pick<ExtensionCommandContext, "waitForIdle">>,
    images: readonly ImageContent[] = [],
  ): Promise<void> {
    const asked = parsePromptCommand(prompt);
    if (!asked) throw new UsageError("Usage: /agy run <command> [<task>]");
    const label = asked.planned ? `/plan ${asked.command}` : asked.command;
    if (needsArgument(asked) && !asked.args) throw new UsageError(`Usage: ${label} <task>`);
    const model = this.#modelFor(ctx);
    if (!model) throw new UsageError(`${NO_ACCOUNT} before running ${label}.`);
    const id = piSessionIdOf(ctx);
    const offered = this.#known(id, model.provider);
    if (offered && !offered.some(({ name }) => `/${name}` === asked.command))
      throw new UsageError(`${notOffered(asked.command)}\n${offerText(offered)}`);
    const command = { prompt, images, label, model };
    if (ctx.isIdle()) return this.#start(command, ctx);
    const isAfterStop = ctx.signal?.aborted === true;
    const waiting = this.#waiting.get(id);
    this.#keep(id, [...(waiting ?? []), { ...command, isAfterStop }]);
    this.#options.host.session.notify(`${label} waits, and starts on ${model.provider}/${model.id} once Pi is idle.`);
    if (!waiting && ctx.waitForIdle) void this.#afterCompaction(ctx);
  }

  /** Starts the command that has waited longest; false when there is none. */
  async runNext(ctx: ExtensionContext): Promise<boolean> {
    const id = piSessionIdOf(ctx);
    const [next, ...rest] = this.#waiting.get(id) ?? [];
    if (!next || !ctx.isIdle()) return false;
    this.#keep(id, rest);
    try {
      await this.#start(next, ctx);
      return true;
    } catch (error) {
      this.#options.host.session.notify(errorMessage(error), "warning");
      return this.runNext(ctx);
    }
  }

  /** Escape takes back what waited when it was pressed. */
  stopped(piSessionId: string): void {
    this.#drop(piSessionId, ({ isAfterStop }) => isAfterStop);
  }

  forget(piSessionId?: string): void {
    for (const id of piSessionId === undefined ? [...this.#waiting.keys()] : [piSessionId]) this.#drop(id, () => false);
  }

  #drop(piSessionId: string, stays: (command: Waiting) => boolean): void {
    const all = this.#waiting.get(piSessionId) ?? [];
    const dropped = all.filter((command) => !stays(command)).map(({ label }) => label);
    this.#keep(piSessionId, all.filter(stays));
    if (dropped.length) this.#options.host.session.notify(`No longer waiting, and not sent: ${dropped.join(", ")}`);
  }

  #keep(piSessionId: string, commands: readonly Waiting[]): void {
    if (commands.length) this.#waiting.set(piSessionId, commands);
    else this.#waiting.delete(piSessionId);
  }

  /** agent_settled tells of the end of a run; that of a compaction the user asked for, Pi tells only a command. */
  async #afterCompaction(ctx: Parameters<AgyCommands["run"]>[1]): Promise<void> {
    try {
      await ctx.waitForIdle?.();
      await this.runNext(ctx);
    } catch {
      // Pi has replaced the session, and what waited there is forgotten.
    }
  }

  #known(piSessionId: string, accountId: string): readonly AcpAvailableCommand[] | undefined {
    const { conversations, pool } = this.#options;
    const binding = conversations.current(piSessionId, accountId);
    const conversation = binding && conversationRef(binding, "orchestration");
    return conversation?.accountId === accountId ? pool.commandsOf(conversation) : undefined;
  }

  async #start({ prompt, images, label, model }: Command, ctx: ExtensionContext): Promise<void> {
    const { host, widget } = this.#options;
    await selectModel(host, ctx, model, label);
    widget.showCommand(label.slice(1));
    // Should a run have begun by now, Pi hands it back as input, and it waits again.
    host.pi.sendUserMessage([{ type: "text", text: prompt }, ...images], {
      expandPromptTemplates: false,
      deliverAs: "followUp",
    });
  }

  /** The selected model when it is AGY's; else the one the settings name, on the first account that has it, or any. */
  #modelFor({ model, modelRegistry }: ExtensionContext): Model<Api> | undefined {
    const { accounts, settings } = this.#options;
    if (accounts.has(model?.provider)) return model;
    return modelOn(modelRegistry.getAvailable(), accounts.ids, [settings.get("model.default")]);
  }
}
