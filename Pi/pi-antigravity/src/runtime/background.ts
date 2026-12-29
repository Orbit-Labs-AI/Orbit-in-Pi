import { callState } from "../acp/tool-calls.ts";
import type { AcpToolCall, AcpToolCallUpdate, AcpUpdateEvent, ConversationRef } from "../acp/types.ts";
import { AGY_BACKGROUND_MESSAGE_TYPE, BACKGROUND_TRANSCRIPT_PREFIX, type BackgroundDetails } from "../entries.ts";
import type { PiHost } from "../host.ts";
import { plainText } from "../kit/text.ts";
import type { UsageReports } from "../metrics/usage-reports.ts";
import { Timer } from "../system/timer.ts";
import type { StepTelemetry } from "../telemetry/types.ts";
import { displaySafe } from "../text/display.ts";
import { plainAgyLine } from "../text/plain.ts";
import { redactSecrets } from "../text/redact.ts";
import type { AntigravityProvider } from "../turns/provider.ts";
import { usageOf } from "../turns/usage-summary.ts";
import { entryFor, field } from "../values.ts";
import type { Conversations } from "./conversations.ts";
import type { Swarms } from "./swarms.ts";

/** AGY has said everything when nothing came for this long. */
const QUIET_MS = 1_500;
const MAX_TEXT = 64 * 1024;

const SIGNS = { running: "…", done: "✓", failed: "✗", "not made": "·" };

type Tool = BackgroundDetails["tools"][number];

/** What AGY said in a conversation and did there since the last message about it. */
interface Burst {
  readonly conversation: ConversationRef;
  readonly tools: Map<string, Tool>;
  readonly quiet: Timer;
  text: string;
}

interface BackgroundOptions {
  readonly host: PiHost;
  readonly conversations: Pick<Conversations, "holding">;
  readonly turns: Pick<AntigravityProvider, "claimSteps">;
  readonly usage: Pick<UsageReports, "outOfTurn" | "turnSettled">;
  readonly swarms: Pick<Swarms, "speaker">;
  readonly quietMs?: number;
}

/** What AGY says while no turn runs, such as a Swarm's coordinator. It waits for its session to be on the screen. */
export class BackgroundReplies {
  readonly #options: BackgroundOptions;
  readonly #bursts = new Map<string, Burst>();

  constructor(options: BackgroundOptions) {
    this.#options = options;
  }

  push(conversation: ConversationRef, event: AcpUpdateEvent): void {
    const { id } = conversation;
    if (!this.#sessionOf(id)) return;
    const burst = entryFor(this.#bursts, id, () => ({
      conversation,
      tools: new Map<string, Tool>(),
      quiet: new Timer(),
      text: "",
    }));
    if (event.type === "text_delta") burst.text = `${burst.text}${event.delta}`;
    else if (event.type === "tool_call" || event.type === "tool_call_update") this.#noteTool(burst, event);
    if (burst.text.length > MAX_TEXT) burst.text = `…${burst.text.slice(-MAX_TEXT)}`;
    burst.quiet.after(this.#options.quietMs ?? QUIET_MS, () => this.#deliver(burst));
  }

  flush(piSessionId: string): void {
    for (const burst of this.#bursts.values())
      if (this.#sessionOf(burst.conversation.id) === piSessionId) this.#deliver(burst);
  }

  dispose(): void {
    for (const { quiet } of this.#bursts.values()) quiet.stop();
    this.#bursts.clear();
  }

  #sessionOf(conversationId: string): string | undefined {
    return this.#options.conversations.holding(conversationId)[0]?.piSessionId;
  }

  /** A call of an agent is told from the agent's own records, and of one that was never made nothing is. */
  #noteTool({ tools }: Burst, { toolCallId, name, status, title, agentId }: AcpToolCall | AcpToolCallUpdate): void {
    if (agentId) return;
    if (callState(status) === "not made") return void tools.delete(toolCallId);
    const known = tools.get(toolCallId);
    tools.set(toolCallId, {
      name: name ?? known?.name ?? "tool",
      status,
      ...field("title", title ?? known?.title),
    });
  }

  #deliver(burst: Burst): void {
    const { host, turns, usage } = this.#options;
    const { conversation, quiet } = burst;
    const { id, accountId } = conversation;
    const piSessionId = this.#sessionOf(id);
    quiet.stop();
    if (piSessionId && !host.session.is(piSessionId)) return;
    this.#bursts.delete(id);
    if (!piSessionId) return;
    const steps = turns.claimSteps(piSessionId, id, accountId);
    if (!burst.text.trim() && !burst.tools.size && !steps.length) return;
    try {
      this.#send(burst, steps);
    } catch {
      // Pi is replacing the session; AGY's conversation has the reply.
    }
    usage.outOfTurn(piSessionId, id, steps, accountId);
    usage.turnSettled(id);
  }

  /** A message AGY has already, so that it is never sent back to it. */
  #send({ conversation, text, tools }: Burst, steps: readonly StepTelemetry[]): void {
    const shown = displaySafe([...tools.values()]);
    const lines = shown.map(({ status, title, name }) => `${SIGNS[callState(status)]} ${plainAgyLine(title ?? name)}`);
    const body = [redactSecrets(plainText(text.trim())), ...lines].filter(Boolean).join("\n") || "(no visible output)";
    const { input, output, cacheRead, cost } = usageOf(steps);
    const details: BackgroundDetails = {
      agySessionId: conversation.id,
      from: this.#options.swarms.speaker(conversation),
      tools: shown,
      steps: steps.length,
      usage: { input, output, cacheRead, costUsd: cost.total },
    };
    this.#options.host.pi.sendMessage(
      {
        customType: AGY_BACKGROUND_MESSAGE_TYPE,
        content: [{ type: "text", text: `${BACKGROUND_TRANSCRIPT_PREFIX}\n${body}` }],
        display: true,
        details,
      },
      { triggerTurn: false },
    );
  }
}
