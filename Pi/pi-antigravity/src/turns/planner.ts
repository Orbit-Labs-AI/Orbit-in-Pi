import { getCurrentTools } from "@earendil-works/pi-ai";
import { parsePromptCommand, promptOf, type PromptCommand } from "../agy/commands.ts";
import type { AcpProfile, AgyEffort } from "../agy/types.ts";
import { selectBridgeTools } from "../bridge/tools.ts";
import type { BridgeTools } from "../bridge/types.ts";
import { agentHash } from "../carrier/agent.ts";
import { splitLongRequest } from "../history/limits.ts";
import {
  allUserInputs,
  trailingToolResults,
  trailingUserInputs,
  type ToolOutcome,
  type UserInput,
} from "../history/messages.ts";
import { ORPHANED_RESULTS, resultsPrompt, TAKEN_OVER } from "../history/prompt-blocks.ts";
import { leadingPrompt } from "../history/system-prompt.ts";
import type { ModelCatalog } from "../models/catalog.ts";
import { toAgyEffort } from "../models/efforts.ts";
import type { TurnRequest } from "../pool/types.ts";
import { conversationOf, swarmEnded, type BindingPatch, type SessionBinding } from "../sessions/binding.ts";
import type { SettingsReader } from "../settings.ts";
import type { TelemetryReaders } from "../telemetry/readers.ts";
import { writePrompt } from "./prompt.ts";
import type { PiRequest } from "./request.ts";
import type { TurnSession } from "./session.ts";
import { agentChanged, currentBinding, Synced } from "./sync.ts";

interface PlannerOptions {
  readonly settings: SettingsReader;
  readonly catalog: Pick<ModelCatalog, "find">;
  readonly telemetry: Pick<TelemetryReaders, "for">;
  readonly modelOnlyTools: () => ReadonlySet<string>;
}

/** A turn for AGY, and what to remember once it has its conversation. */
export interface TurnPlan {
  readonly request: Omit<TurnRequest, "onSessionBound">;
  /** The AGY command it begins with, with its slash. */
  readonly command?: string;
  readonly strictPrompt: Pick<BindingPatch, "strictPromptHash" | "strictPromptThrough">;
  readonly notice?: string;
}

interface Asked {
  readonly input: UserInput;
  readonly runStart: number;
  readonly isHeld: boolean;
  readonly command?: PromptCommand;
  /** The profile it has to go to; else the settings and the session decide. */
  readonly profile?: AcpProfile;
  readonly notice?: string;
}

const merged = (inputs: readonly UserInput[]): UserInput => ({
  text: inputs
    .map(({ text }) => text)
    .filter(Boolean)
    .join("\n\n"),
  images: inputs.flatMap(({ images }) => images),
  media: inputs.flatMap(({ media }) => media),
});

const isEmpty = ({ text, images, media }: UserInput): boolean => !text && !images.length && !media.length;

/** Decides what to send to AGY for a request of Pi: which conversation on which profile, and what it has to be told. */
export class TurnPlanner {
  readonly #options: PlannerOptions;

  constructor(options: PlannerOptions) {
    this.#options = options;
  }

  toolsFor({ messages }: PiRequest): BridgeTools {
    const { settings, modelOnlyTools } = this.#options;
    return selectBridgeTools(getCurrentTools(messages), settings.get("tools.codemodeOnly"), modelOnlyTools());
  }

  plan(request: PiRequest, tools: BridgeTools): TurnPlan | undefined {
    const { messages, session } = request;
    const synced = new Synced(messages, currentBinding(session, messages));
    // Pi asks again: all of the request is still needed, should AGY have lost the conversation meanwhile.
    const isHeld = synced.hasAll;
    const told = isHeld ? 0 : synced.count;
    const { runStart, inputs } = trailingUserInputs(messages, told);
    const input = merged(isHeld ? allUserInputs(messages, runStart) : inputs);
    const command = parsePromptCommand(input.text);
    const tail = trailingToolResults(messages, runStart);
    // One of AGY's commands has to open the prompt; the results are part of its history then.
    if (tail.results.length && !command && (tail.runStart >= told || isEmpty(input)))
      return this.#turn(request, tools, this.#withResults(request, tail, { input, isHeld }));
    if (isEmpty(input)) return undefined;
    // A command does more than ask, so it starts over instead of being answered again.
    return this.#turn(request, tools, {
      input: command?.planned ? { ...input, text: promptOf(command) } : input,
      runStart,
      isHeld: isHeld && !command,
      ...(command ? { command } : {}),
    });
  }

  /** The call was given up before Pi's tool had finished, or another model made it and the user has switched here. */
  #withResults(
    { messages, model, session }: PiRequest,
    { runStart, results }: { readonly runStart: number; readonly results: readonly ToolOutcome[] },
    { input, isHeld }: Pick<Asked, "input" | "isHeld">,
  ): Asked {
    const caller = messages[runStart - 1];
    const isTakenOver = caller?.role === "assistant" && caller.provider !== model.provider;
    const said = isTakenOver ? merged(allUserInputs(messages, runStart)) : input;
    const { text, images } = resultsPrompt(results, isTakenOver ? TAKEN_OVER : ORPHANED_RESULTS);
    const { binding } = session;
    const isOwn = !isTakenOver && binding && conversationOf(binding, binding.activeProfile);
    return {
      input: {
        text: said.text ? `${text}\n\n[User steering message]\n${said.text}` : text,
        images: [...images, ...said.images],
        media: said.media,
      },
      runStart,
      isHeld,
      ...(isOwn ? { profile: binding.activeProfile } : {}),
      ...(isTakenOver || isHeld || session.isOneOff
        ? {}
        : {
            notice:
              "MCP bridge closed while Pi was running a tool; continuing the Antigravity session with its result.",
          }),
    };
  }

  #turn(request: PiRequest, tools: BridgeTools, asked: Asked): TurnPlan {
    const { settings } = this.#options;
    const { messages, session, options, cwd } = request;
    const { command, notice } = asked;
    const isSwarm = command?.command === "/swarm";
    const binding = isSwarm ? session.binding : this.#withoutEndedSwarm(session);
    const profile = asked.profile ?? this.#profile(command, binding);
    const isStrict = profile === "strict";
    // A tool beside codemode asks for no new conversation: AGY declares it whenever it opens the one there is.
    const declared = tools.throughCodemode ? tools.definitions.slice(0, 1) : tools.definitions;
    const agySessionId =
      !binding || session.isOneOff || (isStrict && agentChanged(binding, declared))
        ? undefined
        : conversationOf(binding, profile);
    const held = agySessionId ? new Synced(messages, binding).of(profile) : { count: 0, tookPart: false };
    const lead = leadingPrompt(messages, agySessionId ? binding?.strictPromptThrough : undefined, held.count);
    // Pi summarizes a conversation in one message without tools; AGY would cut its end, which holds the instructions.
    const split =
      session.isOneOff && isStrict && !tools.definitions.length ? splitLongRequest(asked.input.text) : undefined;
    const blocks = writePrompt(split ? { ...asked.input, text: split.message } : asked.input, {
      messages,
      runStart: asked.runStart,
      synced: held.count,
      promptEnd: isStrict ? lead.end : messages.length,
      hasReplies: held.tookPart && binding?.activeProfile === profile,
      isHeld: asked.isHeld,
      isOneOff: session.isOneOff,
      accountId: session.accountId,
      id: `${session.id}/${messages.length}`,
    });
    return {
      request: {
        piSessionId: session.id,
        accountId: session.accountId,
        cwd,
        profile,
        ...(agySessionId ? { agySessionId } : {}),
        ...this.#model(request),
        mode: command?.planned ? "plan" : settings.get("acp.mode"),
        ...(isStrict
          ? {
              systemPrompt: [lead.text, split?.systemPart].filter(Boolean).join("\n\n"),
              bridgeTools: tools.definitions,
            }
          : {}),
        ...blocks,
        oneOff: session.isOneOff,
        ...(options.signal ? { signal: options.signal } : {}),
      },
      ...(command ? { command: command.command } : {}),
      strictPrompt: { strictPromptHash: agentHash(declared), strictPromptThrough: lead.through },
      ...(notice ? { notice } : {}),
    };
  }

  #profile(command: PromptCommand | undefined, binding: SessionBinding | undefined): AcpProfile {
    if (command) return "orchestration";
    const chosen = this.#options.settings.get("acp.profile");
    if (chosen !== "auto") return chosen;
    // While a Swarm runs, what the user says goes to its coordinator.
    return binding?.activeProfile === "orchestration" && binding.activeSwarmConvId ? "orchestration" : "strict";
  }

  /** A Swarm whose workers are done holds the session no longer. */
  #withoutEndedSwarm(session: TurnSession): SessionBinding | undefined {
    const { binding, accountId } = session;
    if (!binding?.activeSwarmConvId) return binding;
    const swarm = this.#options.telemetry.for(accountId).readSwarmStatus(binding.activeSwarmConvId);
    return swarm?.hasLiveWorkers ? binding : session.patch(swarmEnded(binding));
  }

  #model({ model, options }: PiRequest): { model: string; effort?: AgyEffort } {
    const listed = this.#options.catalog.find(model.id);
    return {
      model: listed?.slug ?? model.id,
      ...(listed?.efforts?.length ? { effort: toAgyEffort(options.reasoning, listed.efforts) } : {}),
    };
  }
}
