import { plainLine } from "../kit/text.ts";
import { asRecord, asString } from "../values.ts";
import { parsePermissionRequest } from "./decode.ts";
import { invalidForm, parseForm } from "./forms.ts";
import type { SessionOptions } from "./session-options.ts";
import { askQuestionsOf } from "./tool-details.ts";
import type { ActiveTurn } from "./turn.ts";
import type {
  AcpPermissionRequest,
  AcpUpdateEvent,
  AskQuestionItem,
  ConversationListener,
  ConversationRef,
  DialogContext,
} from "./types.ts";

const PERMISSION = "session/request_permission";
const FORM = "elicitation/create";
const CANCELLED = { outcome: { outcome: "cancelled" } };
const CANCEL = { action: "cancel" };

interface Scope {
  readonly open: boolean;
  readonly replaying: boolean;
  readonly requests: ClientRequests | undefined;
  readonly turn: ActiveTurn | undefined;
}

function identifier(id: unknown): string | undefined {
  const text = asString(id);
  return text?.trim() && plainLine(text) === text ? text : undefined;
}

function validPermission({ options, toolCall }: AcpPermissionRequest): boolean {
  if (!identifier(toolCall?.toolCallId) || !options.length) return false;
  const ids = options.map(({ optionId }) => identifier(optionId));
  return ids.every(Boolean) && new Set(ids).size === ids.length;
}

function chosen(optionId?: string): object {
  return optionId ? { outcome: { outcome: "selected", optionId } } : CANCELLED;
}

/** A child must be known to exactly one open conversation on this connection, not just the last one to speak. */
function owner(sessions: ReadonlyMap<string, Scope>, id: string): Scope | undefined {
  const direct = sessions.get(id);
  if (direct?.open) return direct;
  let parent: Scope | undefined;
  for (const scope of sessions.values()) {
    if (!scope.open || !scope.requests?.worker(id)) continue;
    if (parent) return undefined;
    parent = scope;
  }
  return parent;
}

export async function answerRequest(
  sessions: ReadonlyMap<string, Scope>,
  supportsForms: boolean,
  method: string,
  params: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  if (method !== FORM && method !== PERMISSION) throw new Error(`client capability not enabled: ${method}`);
  const raw = asRecord(params);
  const id = identifier(raw.sessionId);
  if (method === FORM && (!supportsForms || !id || (raw.toolCallId != null && !identifier(raw.toolCallId))))
    invalidForm();
  const scope = id && owner(sessions, id);
  const cancelled = method === FORM ? CANCEL : CANCELLED;
  if (!scope || !scope.requests || scope.replaying || !id) return cancelled;
  const { requests, turn } = scope;
  const bypassBackground =
    method === PERMISSION && requests.listener.autoApprovesPermissions === true && requests.mode !== "plan";
  if (!turn && !requests.isCurrent() && !bypassBackground) return cancelled;
  const tool = method === FORM ? identifier(raw.toolCallId) : identifier(asRecord(raw.toolCall).toolCallId);
  const generation = requests.signalOf(id, tool);
  const active = AbortSignal.any([signal, generation]);
  if (active.aborted) return cancelled;
  turn?.pauseInactivity();
  try {
    if (method === FORM) {
      const form = parseForm(raw);
      if (tool && turn) requests.handled(id, tool);
      const answer = await requests.listener.elicit(form, requests.context(id, tool, active));
      return active.aborted ? CANCEL : answer;
    }
    const permission = parsePermissionRequest(raw);
    if (!validPermission(permission)) return CANCELLED;
    const optionId = await requests.listener.permission(permission, requests.context(id, tool, active));
    const selected = permission.options.find((option) => option.optionId === optionId);
    if (tool && turn && !generation.aborted && (active.aborted || !selected?.kind?.startsWith("allow")))
      requests.handled(id, tool);
    if (active.aborted) return CANCELLED;
    return chosen(selected?.optionId ?? permission.options.find(({ kind }) => kind === "reject_once")?.optionId);
  } finally {
    turn?.resumeInactivity();
  }
}

/** Owns the pending dialogs and chat fallbacks for one open ACP conversation. */
export class ClientRequests {
  readonly listener: ConversationListener;
  readonly #conversation: ConversationRef;
  readonly #options: SessionOptions;
  readonly #pending = new Map<string, AskQuestionItem[] | "handled">();
  #lifetime = new AbortController();
  #turn = new AbortController();

  constructor(listener: ConversationListener, conversation: ConversationRef, options: SessionOptions) {
    this.listener = listener;
    this.#conversation = conversation;
    this.#options = options;
  }

  /** Withdraws a request. A worker goes on after its coordinator's turn, and so does what it asks. */
  signalOf(id: string, tool: string | undefined): AbortSignal {
    return this.#childOf(id, tool) ? this.#lifetime.signal : this.#turn.signal;
  }

  get mode(): string | undefined {
    return this.#options.mode;
  }

  isCurrent(): boolean {
    return this.listener.owns(this.#conversation);
  }

  worker(id: string): string | undefined {
    if (!/^[\w-]+$/.test(this.#conversation.id)) return undefined;
    return this.listener.workerName(this.#conversation, id);
  }

  context(id: string, tool: string | undefined, signal: AbortSignal): DialogContext {
    const { id: root, accountId, profile } = this.#conversation;
    const child = this.#childOf(id, tool);
    const worker = child && this.worker(child);
    const who = worker ? `Worker: ${worker} (${child})` : child ? `AGY child: ${child}` : "AGY";
    const source = [`${who} · ${accountId} · ${profile}`, `Conversation: ${root}`, ...(tool ? [`Call: ${tool}`] : [])]
      .map(plainLine)
      .join("\n");
    return { signal, source, mode: this.#options.mode };
  }

  track(event: AcpUpdateEvent): void {
    if (event.type !== "tool_call" && event.type !== "tool_call_update") return;
    const { toolCallId: id, status } = event;
    if (status !== "pending") {
      if (this.#pending.has(id) && ["failed", "completed", "cancelled"].includes(status))
        this.handled(this.#conversation.id, id);
      return;
    }
    const known = this.#pending.get(id);
    if (known === "handled" || (!known && event.name !== "ask_question")) return;
    if (known?.length) {
      event.askQuestions = known;
      return;
    }
    // The name and the questions can arrive in separate updates for the same call.
    const questions = askQuestionsOf(event.name ?? "ask_question", event.args) ?? [];
    this.#pending.set(id, questions);
    if (!questions.length) return;
    const { source } = this.context(this.#conversation.id, id, this.#turn.signal);
    for (const question of questions) question.source = source;
    event.askQuestions = questions;
  }

  handled(sessionId: string, tool: string): void {
    const id = sessionId === this.#conversation.id ? tool : `${sessionId}:${tool}`;
    const questions = this.#pending.get(id);
    if (questions && questions !== "handled") for (const question of questions) question.handled = true;
    this.#pending.set(id, "handled");
  }

  cancel(): void {
    for (const items of this.#pending.values())
      if (items !== "handled") for (const question of items) question.handled = true;
    this.#pending.clear();
    this.#lifetime.abort();
    this.#turn.abort();
  }

  finishTurn(): void {
    this.#pending.clear();
    if (this.#lifetime.signal.aborted) return;
    this.#turn.abort();
    this.resume();
  }

  resume(): void {
    if (this.#lifetime.signal.aborted) this.#lifetime = new AbortController();
    if (this.#turn.signal.aborted) this.#turn = new AbortController();
  }

  /** The conversation of an agent AGY started. AGY also asks for one under the parent, before the ID of its call. */
  #childOf(id: string, tool: string | undefined): string | undefined {
    const { id: root } = this.#conversation;
    const child = id === root ? tool?.match(/^([\w-]+):.+/)?.[1] : id;
    return child === root ? undefined : child;
  }
}
