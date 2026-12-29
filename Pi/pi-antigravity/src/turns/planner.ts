import { getCurrentTools } from "@earendil-works/pi-ai";
import { parsePromptCommand, promptOf, type PromptCommand } from "../agy/commands.ts";
import type { AcpProfile, AgyEffort } from "../agy/types.ts";
import { selectBridgeTools } from "../bridge/tools.ts";
import type { BridgeTools } from "../bridge/types.ts";
import { agentHash } from "../carrier/agent.ts";
import { splitLongRequest } from "../history/limits.ts";
import {
  allUserInputs,
  isEmpty,
  textOf,
  trailingToolResults,
  trailingUserInputs,
  type PlacedInput,
  type ToolOutcome,
  type Transcript,
  type UserInput,
} from "../history/messages.ts";
import { ORPHANED_RESULTS, resultsPrompt, TAKEN_OVER } from "../history/prompt-blocks.ts";
import { leadingPrompt } from "../history/system-prompt.ts";
import type { ModelCatalog } from "../models/catalog.ts";
import { toAgyEffort } from "../models/efforts.ts";
import type { TurnRequest } from "../pool/types.ts";
import type { ActiveSession } from "../sessions/active.ts";
import { conversationOf, swarmEnded, type BindingPatch, type SessionBinding } from "../sessions/binding.ts";
import type { SettingsReader } from "../settings.ts";
import { askingConversation } from "./message.ts";
import { writePrompt } from "./prompt.ts";
import type { PiRequest } from "./request.ts";
import type { TurnSession } from "./session.ts";
import { agentChanged, currentBinding, Synced } from "./sync.ts";
import type { TurnListener } from "./types.ts";

interface PlannerOptions {
  readonly active: Pick<ActiveSession, "context">;
  readonly settings: SettingsReader;
  readonly catalog: Pick<ModelCatalog, "find">;
  readonly listener: Pick<TurnListener, "swarmWorks">;
  readonly modelOnlyTools: () => ReadonlySet<string>;
}

/** A turn for AGY, and what to remember once it has its conversation. */
export interface TurnPlan {
  readonly request: Omit<TurnRequest, "onSessionBound">;
  /** The AGY command it begins with, with its slash. */
  readonly command?: string;
  /** A command of the conversation itself does not take in Pi's history. */
  readonly sessionOnly: boolean;
  readonly strictPrompt: Pick<BindingPatch, "strictPromptHash" | "strictPromptThrough">;
  readonly notice?: string;
}

interface Asked {
  readonly input: UserInput;
  /** The transcript with what is asked at its end, where Pi's has something behind it. */
  readonly messages?: Transcript;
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

/** Pi turns extension notes into user messages for the provider. Only the submitted input can start a workflow. */
function commandIn(
  inputs: readonly PlacedInput[],
  messages: Transcript,
  active: PlannerOptions["active"],
): Asked | undefined {
  if (!inputs.some(({ text }) => text.startsWith("/"))) return undefined;
  let submitted = inputs.at(-1);
  const manager = inputs.length > 1 && active.context?.sessionManager;
  if (manager) {
    const user = manager.buildSessionProjection().messages.findLast((message) => message.role === "user");
    if (!user) return undefined;
    const text = textOf(user.content).trim();
    submitted = inputs.findLast((input) => messages[input.index]?.timestamp === user.timestamp && input.text === text);
  }
  if (!submitted) return undefined;
  const { index, ...input } = submitted;
  const command = parsePromptCommand(input.text);
  if (!command && !inputs.some((note) => note !== submitted && parsePromptCommand(note.text))) return undefined;
  // AGY expands a command only at the very start of its prompt. The notes on either side go with the history.
  return {
    ...(command ? { command } : {}),
    input: command ? { ...input, text: promptOf(command) } : input,
    ...(index === messages.length - 1
      ? {}
      : { messages: [...messages.toSpliced(index, 1), ...messages.slice(index, index + 1)] }),
    runStart: messages.length - 1,
    isHeld: false,
  };
}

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
    const commanded = commandIn(inputs, messages, this.#options.active);
    if (commanded) return this.#turn(request, tools, commanded);
    const input = merged(isHeld ? allUserInputs(messages, runStart) : inputs);
    const tail = trailingToolResults(messages, runStart);
    if (tail.results.length && (tail.runStart >= told || isEmpty(input)))
      return this.#turn(request, tools, this.#withResults(request, tail, { input, isHeld }));
    return isEmpty(input) ? undefined : this.#turn(request, tools, { input, runStart, isHeld });
  }

  /** The call was given up before Pi's tool had finished, or another model made it and the user has switched here. */
  #withResults(
    { messages, model, session, continuingTools }: PiRequest,
    { runStart, results }: { readonly runStart: number; readonly results: readonly ToolOutcome[] },
    { input, isHeld }: Pick<Asked, "input" | "isHeld">,
  ): Asked {
    const caller = messages[runStart - 1];
    const isTakenOver = caller?.role === "assistant" && caller.provider !== model.provider;
    const said = isTakenOver ? merged(allUserInputs(messages, runStart)) : input;
    const preamble = continuingTools
      ? "[Pi continued your turn with a new prompt. Use the results below without re-running completed actions.]"
      : ORPHANED_RESULTS;
    const { text, images } = resultsPrompt(results, isTakenOver ? TAKEN_OVER : preamble);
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
      ...(isTakenOver || continuingTools || isHeld || session.isOneOff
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
    const profile = asked.profile ?? this.#profile(asked, messages, binding);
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
    const sessionOnly = command?.command === "/usage" || command?.command === "/compact";
    const blocks = writePrompt(split ? { ...asked.input, text: split.message } : asked.input, {
      messages: asked.messages ?? messages,
      runStart: asked.runStart,
      synced: held.count,
      promptEnd: isStrict ? lead.end : messages.length,
      hasReplies: held.tookPart && binding?.activeProfile === profile,
      isHeld: asked.isHeld,
      isOneOff: session.isOneOff || sessionOnly,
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
        ...this.modelFor(request),
        mode: command?.planned ? "plan" : settings.get("acp.mode"),
        ...(isStrict
          ? {
              systemPrompt: [lead.text, split?.systemPart].filter(Boolean).join("\n\n"),
              bridgeTools: tools.definitions,
            }
          : {}),
        ...blocks,
        ...(command ? { command: command.command.slice(1) } : {}),
        oneOff: session.isOneOff,
        ...(options.signal ? { signal: options.signal } : {}),
      },
      ...(command ? { command: command.command } : {}),
      sessionOnly,
      strictPrompt: { strictPromptHash: agentHash(declared), strictPromptThrough: lead.through },
      ...(notice ? { notice } : {}),
    };
  }

  #profile({ command, isHeld }: Asked, messages: Transcript, binding: SessionBinding | undefined): AcpProfile {
    if (command) return "orchestration";
    // When Pi asks again, the conversation that has the request answers; and one that has asked gets the answer.
    if (isHeld && binding) return binding.activeProfile;
    if (binding?.orchSessionId && askingConversation(messages) === binding.orchSessionId) return "orchestration";
    const chosen = this.#options.settings.get("acp.profile");
    if (chosen !== "auto") return chosen;
    // While a Swarm runs, what the user says goes to its coordinator.
    return binding?.activeProfile === "orchestration" && binding.activeSwarmConvId ? "orchestration" : "strict";
  }

  #withoutEndedSwarm(session: TurnSession): SessionBinding | undefined {
    const { binding, accountId } = session;
    if (!binding?.activeSwarmConvId) return binding;
    const swarm = { id: binding.activeSwarmConvId, profile: "orchestration", accountId } as const;
    return this.#options.listener.swarmWorks(swarm) ? binding : session.patch(swarmEnded(binding));
  }

  modelFor({ model, options }: PiRequest): { model: string; effort?: AgyEffort } {
    const listed = this.#options.catalog.find(model.id);
    return {
      model: listed?.slug ?? model.id,
      ...(listed?.efforts?.length ? { effort: toAgyEffort(options.reasoning, listed.efforts) } : {}),
    };
  }
}
