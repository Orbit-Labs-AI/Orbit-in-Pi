import type { Form, FormAnswer } from "../acp/forms.ts";
import type {
  AcpPermissionRequest,
  AcpUpdateEvent,
  ConversationListener,
  ConversationRef,
  DialogContext,
  Quiet,
} from "../acp/types.ts";
import type { PermissionGate } from "../dialogs/permissions.ts";
import type { PiHost } from "../host.ts";
import { conversationRef } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { TelemetryReaders } from "../telemetry/readers.ts";
import { plainAgyLine } from "../text/plain.ts";
import type { ActivityWidget } from "../transcript/widget.ts";
import type { BackgroundReplies } from "./background.ts";
import type { Conversations } from "./conversations.ts";

interface ConversationEventOptions {
  readonly host: PiHost;
  readonly store: Pick<SessionStore, "patch">;
  readonly gate: PermissionGate;
  readonly workerName: ConversationListener["workerName"];
  readonly conversations: Pick<Conversations, "holding">;
  readonly background: Pick<BackgroundReplies, "push">;
  readonly telemetry: Pick<TelemetryReaders, "for">;
  readonly widget: Pick<ActivityWidget, "showQuiet">;
}

export class ConversationEvents implements ConversationListener {
  readonly #options: ConversationEventOptions;

  constructor(options: ConversationEventOptions) {
    this.#options = options;
  }

  get supportsForms(): boolean {
    const ctx = this.#options.host.session.context;
    return ctx?.mode === "tui" && ctx.hasUI;
  }

  get autoApprovesPermissions(): boolean {
    return this.#options.gate.autoApproves;
  }

  owns({ id, accountId, profile }: ConversationRef): boolean {
    const { conversations, host } = this.#options;
    return conversations.holding(id).some(({ binding, piSessionId }) => {
      const here = conversationRef(binding, profile);
      return here?.id === id && here.accountId === accountId && host.session.is(piSessionId);
    });
  }

  workerName(conversation: ConversationRef, workerId: string): string | undefined {
    return this.#options.workerName(conversation, workerId);
  }

  permission(request: AcpPermissionRequest, context: DialogContext): Promise<string | undefined> {
    return this.#options.gate.answer(request, context);
  }

  elicit(form: Form, context: DialogContext): Promise<FormAnswer> {
    return this.#options.gate.elicit(form, context);
  }

  /** Names the Pi session after its conversation, unless it has a name. */
  title({ id }: ConversationRef, title: string): void {
    const { host } = this.#options;
    const name = plainAgyLine(title);
    if (name && this.#isOnScreen(id) && !host.pi.getSessionName()) host.pi.setSessionName(name);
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

  agentsSeenAt({ id, accountId }: ConversationRef): number {
    return this.#options.telemetry.for(accountId).agentsSeenAt(id);
  }

  quiet({ id }: ConversationRef, quiet: Quiet | undefined): void {
    if (this.#isOnScreen(id)) this.#options.widget.showQuiet(quiet);
  }

  #isOnScreen(conversationId: string): boolean {
    const { host, conversations } = this.#options;
    return conversations.holding(conversationId).some(({ piSessionId }) => host.session.is(piSessionId));
  }

  #align(accountId: string, size: number): void {
    this.#options.host.session.read(({ model, modelRegistry }) => {
      if (model?.provider !== accountId) return;
      const listed = modelRegistry.getAll().filter(({ provider, id }) => provider === accountId && id === model.id);
      for (const entry of [model, ...listed]) if (!Object.isFrozen(entry)) entry.contextWindow = size;
    });
  }
}
