import type {
  AcpAvailableCommand,
  AcpPermissionRequest,
  AcpUpdateEvent,
  ConversationListener,
  ConversationRef,
} from "../acp/types.ts";
import type { PermissionGate } from "../dialogs/permissions.ts";
import type { PiHost } from "../host.ts";
import type { SessionStore } from "../sessions/store.ts";
import { plainAgyLine } from "../text/plain.ts";
import type { AgyCommands } from "./agy-commands.ts";
import type { BackgroundReplies } from "./background.ts";
import type { Conversations } from "./conversations.ts";

interface ConversationEventOptions {
  readonly host: PiHost;
  readonly store: Pick<SessionStore, "patch">;
  readonly gate: PermissionGate;
  readonly commands: Pick<AgyCommands, "setOffered">;
  readonly conversations: Pick<Conversations, "holding">;
  readonly background: Pick<BackgroundReplies, "push">;
}

export class ConversationEvents implements ConversationListener {
  readonly #options: ConversationEventOptions;

  constructor(options: ConversationEventOptions) {
    this.#options = options;
  }

  permission(request: AcpPermissionRequest): Promise<string | undefined> {
    return this.#options.gate.answer(request);
  }

  commands({ id, profile }: ConversationRef, availableCommands: AcpAvailableCommand[]): void {
    const { commands, conversations, store } = this.#options;
    commands.setOffered(
      profile,
      availableCommands.map(({ name }) => name),
    );
    for (const { binding } of conversations.holding(id)) store.patch(binding.piSessionId, { availableCommands });
  }

  /** Names the Pi session after its conversation, unless it has a name. */
  title({ id }: ConversationRef, title: string): void {
    const { host, conversations } = this.#options;
    const name = plainAgyLine(title);
    if (!name || !conversations.holding(id).some(({ piSessionId }) => host.session.is(piSessionId))) return;
    if (!host.pi.getSessionName()) host.pi.setSessionName(name);
  }

  /** The window AGY really has for the conversation, which Pi's meter and its compaction then go by. */
  contextWindow({ id, accountId }: ConversationRef, size: number): void {
    const { conversations, store, host } = this.#options;
    for (const { binding, piSessionId } of conversations.holding(id)) {
      store.patch(binding.piSessionId, { lastContextWindow: size });
      if (host.session.is(piSessionId)) this.#align(accountId, size);
    }
  }

  betweenTurns(conversation: ConversationRef, event: AcpUpdateEvent): void {
    this.#options.background.push(conversation, event);
  }

  #align(accountId: string, size: number): void {
    this.#options.host.session.read(({ model, modelRegistry }) => {
      if (model?.provider !== accountId) return;
      const listed = modelRegistry.getAll().filter(({ provider, id }) => provider === accountId && id === model.id);
      for (const entry of [model, ...listed]) if (!Object.isFrozen(entry)) entry.contextWindow = size;
    });
  }
}
