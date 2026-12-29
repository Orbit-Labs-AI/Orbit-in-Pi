import {
  hasApi,
  lazyStream,
  type AnyModel,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";

/** They refuse encrypted reasoning that another organization's key got (invalid_encrypted_content). */
const BOUND_REASONING = new Set(["openai", "openai-codex", "azure"]);

/** Anthropic's refusal fallbacks name their provider, for its prices, so they move along. */
function rename<T extends AnyModel>(model: T, from: string, to: string): T {
  const renamed: T = { ...model, provider: to };
  if (!hasApi(renamed, "anthropic-messages") || !renamed.compat?.allowedFallbackModels) return renamed;
  const allowedFallbackModels = renamed.compat.allowedFallbackModels.map((fallback) =>
    fallback.provider === from ? { ...fallback, provider: to } : fallback,
  );
  return { ...renamed, compat: { ...renamed.compat, allowedFallbackModels } };
}

const messageOf = (event: AssistantMessageEvent): AssistantMessage =>
  "partial" in event ? event.partial : event.type === "done" ? event.message : event.error;

/**
 * An account's id and its base's. pi-ai's request code branches on the exact provider id (Copilot's headers, OpenAI's
 * tool call ids, OpenRouter's caching), so the base gets everything under its own, and the session keeps the account's.
 */
export class Alias {
  readonly id: string;
  readonly base: string;
  readonly #siblings: () => readonly string[];

  /** `siblings`, the accounts of the base, may grow while Pi runs. */
  constructor(id: string, base: string, siblings: () => readonly string[]) {
    this.id = id;
    this.base = base;
    this.#siblings = siblings;
  }

  own<T extends AnyModel>(model: T): T {
    return rename(model, this.base, this.id);
  }

  model<T extends AnyModel>(model: T): T {
    return model.provider === this.id ? rename(model, this.id, this.base) : model;
  }

  context<T extends { messages: Context["messages"] }>(context: T): T {
    const siblings = BOUND_REASONING.has(this.base) ? undefined : new Set(this.#siblings());
    let changed = false;
    const messages = context.messages.map((message) => {
      if (message.role !== "assistant") return message;
      const provider = this.#seenByBase(message.provider, siblings);
      if (provider === message.provider) return message;
      changed = true;
      return { ...message, provider };
    });
    return changed ? { ...context, messages } : context;
  }

  reply(model: Model<Api>, reply: AssistantMessageEventStream): AssistantMessageEventStream {
    const claim = (message: AssistantMessage): AssistantMessage => Object.assign(message, { provider: this.id });
    async function* events(): AsyncGenerator<AssistantMessageEvent> {
      for await (const event of reply) {
        claim(messageOf(event));
        yield event;
      }
    }
    return lazyStream(model, async () => Object.assign(events(), { result: async () => claim(await reply.result()) }));
  }

  #seenByBase(provider: string, siblings: ReadonlySet<string> | undefined): string {
    if (siblings) return siblings.has(provider) ? this.base : provider;
    if (provider === this.id) return this.base;
    return provider === this.base ? `${provider} (another account)` : provider;
  }
}
