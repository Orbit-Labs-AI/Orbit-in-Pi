import type { ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "../accounts/accounts.ts";
import type { SteerDeliveryResult } from "../acp/turn-types.ts";
import { AGY_STEER_ENTRY_TYPE, STEER_TRANSCRIPT_PREFIX, type SteerDetails } from "../entries.ts";
import type { PiHost } from "../host.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import type { AntigravityProvider } from "../turns/provider.ts";

/** Pi Rich Content's chips for pasted files; its own input handler attaches what they stand for. */
const ATTACHMENT_CHIP = /\[(?:Image|PDF|Word|Sheet|Slides|Archive|Audio|Video|Folder|File) #\d+\]/;

const CONTINUE = { action: "continue" } as const satisfies InputEventResult;

export interface SteeringOptions {
  readonly host: PiHost;
  readonly accounts: Pick<Accounts, "has">;
  readonly turns: Pick<AntigravityProvider, "steer">;
}

/** Brings what the user says while AGY works into the running turn, instead of between two turns as Pi does. */
export class Steering {
  readonly #options: SteeringOptions;

  constructor(options: SteeringOptions) {
    this.#options = options;
  }

  async input({ text, images, streamingBehavior }: InputEvent, ctx: ExtensionContext): Promise<InputEventResult> {
    const { accounts, turns, host } = this.#options;
    if (streamingBehavior !== "steer" || ctx.isIdle() || !accounts.has(ctx.model?.provider)) return CONTINUE;
    // Pi Rich Content attaches files after this handler, or waits for the user message to come: it goes Pi's way.
    if (ATTACHMENT_CHIP.test(text)) return CONTINUE;
    const { delivered, via } = await turns
      .steer(piSessionIdOf(ctx), text, images)
      .catch((): SteerDeliveryResult => ({ delivered: false, via: "none" }));
    if (!delivered) return CONTINUE;
    this.#keep(text, images ?? [], via);
    host.session.notify(`Steered active AGY turn (${via}).`);
    return { action: "handled" };
  }

  /** The transcript has it too: other models, a compaction and a fork read it there. */
  #keep(text: string, images: NonNullable<InputEvent["images"]>, via: string): void {
    const details: SteerDetails = { via, imageCount: images.length, timestamp: Date.now() };
    try {
      this.#options.host.pi.sendMessage(
        {
          customType: AGY_STEER_ENTRY_TYPE,
          content: [{ type: "text", text: `${STEER_TRANSCRIPT_PREFIX}\n${text}` }, ...images],
          display: true,
          details,
        },
        { triggerTurn: false },
      );
    } catch {
      // AGY has it; only the trace in the transcript is missing.
    }
  }
}
