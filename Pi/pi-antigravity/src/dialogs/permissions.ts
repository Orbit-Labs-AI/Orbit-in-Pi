import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Form, FormAnswer } from "../acp/forms.ts";
import { mcpTarget } from "../acp/tool-calls.ts";
import type { AcpPermissionRequest, DialogContext } from "../acp/types.ts";
import { lazy } from "../kit/lazy.ts";
import type { ActiveSession } from "../sessions/active.ts";
import type { SettingsReader } from "../settings.ts";
import { inDialog } from "./queue.ts";

const review = lazy(() => import("./permission-text.ts"), "tui");
const forms = lazy(() => import("./form.ts"), "tui");

const HARMLESS_KINDS = ["read", "search", "think"];

/** In accept-edits and auto AGY gives a verdict with every request. This one says that no rule, hook or guard matched. */
const NOTHING_MATCHED = "default_fallback";

function isSingledOut({ autoReview }: AcpPermissionRequest): boolean {
  const trigger = autoReview?.trigger;
  return trigger !== undefined && trigger.type !== NOTHING_MATCHED;
}

/** AGY asks about what its mode does not cover; with nobody to ask, only edits and what changes nothing are approved. */
function isCovered(mode: string | undefined, kind = ""): boolean {
  const asked = kind.trim().toLowerCase();
  return (mode === "accept-edits" || mode === "auto") && (asked === "edit" || HARMLESS_KINDS.includes(asked));
}

export class PermissionGate {
  readonly #session: ActiveSession;
  readonly #settings?: Pick<SettingsReader, "get">;

  constructor(session: ActiveSession, settings?: Pick<SettingsReader, "get">) {
    this.#session = session;
    this.#settings = settings;
  }

  get autoApproves(): boolean {
    return this.#settings?.get("acp.mode") === "always-proceed";
  }

  /** The option to answer with; none denies the request. */
  async answer(request: AcpPermissionRequest, context?: DialogContext): Promise<string | undefined> {
    const { options, toolCall } = request;
    const allow = options.find(({ kind }) => kind === "allow_once");
    const refuse = options.find(({ kind }) => kind === "reject_once");
    const mcp = toolCall && mcpTarget(toolCall, toolCall.args);
    if (mcp?.isBridgeCall) return allow?.optionId;
    const bypass = this.#settings ? this.autoApproves : context?.mode === "always-proceed";
    if (bypass && context?.mode !== "plan") return allow?.optionId;
    const ctx = this.#session.context;
    if (ctx?.hasUI && ctx.mode === "tui") return this.#ask(ctx, request, context);
    const isAllowed = ctx !== undefined && !mcp && !isSingledOut(request) && isCovered(context?.mode, toolCall?.kind);
    return (isAllowed ? allow : refuse)?.optionId;
  }

  async #ask(
    ctx: ExtensionContext,
    request: AcpPermissionRequest,
    context?: DialogContext,
  ): Promise<string | undefined> {
    const { id } = this.#session;
    const answer = await inDialog(ctx, context?.signal, async ({ ui, signal }) => {
      const { reviewPermission } = await review();
      return reviewPermission(ui, request, context?.source ?? "AGY", signal);
    });
    return this.#session.id === id ? answer : undefined;
  }

  async elicit(form: Form, context: DialogContext): Promise<FormAnswer> {
    const ctx = this.#session.context;
    const id = this.#session.id;
    if (!ctx?.hasUI || ctx.mode !== "tui") return { action: "cancel" };
    const answer = await inDialog(ctx, context.signal, async (prompt) => {
      const { fillForm } = await forms();
      return fillForm(prompt, form, context.source);
    });
    return answer && id === this.#session.id ? answer : { action: "cancel" };
  }
}
