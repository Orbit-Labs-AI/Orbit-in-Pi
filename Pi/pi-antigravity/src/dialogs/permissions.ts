import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Form, FormAnswer } from "../acp/forms.ts";
import type { AcpPermissionRequest, DialogContext } from "../acp/types.ts";
import { bridgeTool, isBridgeServer } from "../agy/bridge-names.ts";
import { lazy } from "../kit/lazy.ts";
import type { ActiveSession } from "../sessions/active.ts";
import type { SettingsReader } from "../settings.ts";
import { trimmedString } from "../values.ts";
import { inDialog } from "./queue.ts";

const review = lazy(() => import("./permission-text.ts"), "tui");
const forms = lazy(() => import("./form.ts"), "tui");

const SERVER_ARGUMENTS = ["ServerName", "serverName", "server_name", "server", "mcpServer"];
const HARMLESS_KINDS = ["read", "search", "think"];

/** Only the server's name decides: a title is free text the model can shape, and approves nothing. */
function asksForPi({ toolCall }: AcpPermissionRequest): boolean {
  if (!toolCall || toolCall.hasAlternateInput) return false;
  const name = (toolCall.name ?? "").trim().toLowerCase();
  const args = toolCall.args ?? {};
  const servers = SERVER_ARGUMENTS.filter((key) => Object.hasOwn(args, key)).map((key) => trimmedString(args[key]));
  if (new Set(servers).size > 1 || !servers.every(isBridgeServer)) return false;
  if (isBridgeServer(name) || bridgeTool(name)) return true;
  const isWrapper =
    /(?:^|[:/])call_mcp_tool$/.test(name) || name === "mcp_tool" || (!name && toolCall.kind?.toLowerCase() === "mcp");
  return isWrapper && servers.length > 0;
}

/** AGY asks about what its mode does not cover; with nobody to ask, only edits and what changes nothing are approved. */
function isCovered(mode: string, kind = ""): boolean {
  const asked = kind.trim().toLowerCase();
  return (mode === "accept-edits" || mode === "auto") && (asked === "edit" || HARMLESS_KINDS.includes(asked));
}

export class PermissionGate {
  readonly #session: ActiveSession;
  readonly #settings: SettingsReader;

  constructor(session: ActiveSession, settings: SettingsReader) {
    this.#session = session;
    this.#settings = settings;
  }

  /** The option to answer with; none denies the request. */
  async answer(request: AcpPermissionRequest, context?: DialogContext): Promise<string | undefined> {
    const { options, toolCall } = request;
    const allow = options.find(({ kind }) => kind === "allow_once");
    const refuse = options.find(({ kind }) => kind === "reject_once");
    if (!request.autoReview && asksForPi(request)) return allow?.optionId;
    const ctx = this.#session.context;
    if (ctx?.hasUI && ctx.mode === "tui") return this.#ask(ctx, request, context);
    const isAllowed =
      ctx !== undefined && !request.autoReview && isCovered(this.#settings.get("acp.mode"), toolCall?.kind);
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
