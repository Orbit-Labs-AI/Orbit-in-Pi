import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { AcpPermissionOption, AcpPermissionRequest } from "../acp/types.ts";
import { bridgeTool, isBridgeServer } from "../agy/bridge-names.ts";
import type { ActiveSession } from "../sessions/active.ts";
import type { SettingsReader } from "../settings.ts";
import { plainAgyLine } from "../text/plain.ts";
import { firstField } from "../values.ts";
import { labelled } from "./choice.ts";
import { describeRequest } from "./permission-text.ts";

const SERVER_ARGUMENTS = ["ServerName", "serverName", "server_name", "server", "mcpServer"];
const HARMLESS_KINDS = ["read", "search", "think"];

/** Only the server's name decides: a title is free text the model can shape, and approves nothing. */
function asksForPi({ toolCall }: AcpPermissionRequest): boolean {
  if (!toolCall) return false;
  const name = (toolCall.name ?? "").trim().toLowerCase();
  if (isBridgeServer(name) || bridgeTool(name)) return true;
  const isWrapper =
    /(?:^|[:/])call_mcp_tool$/.test(name) || name === "mcp_tool" || (!name && toolCall.kind?.toLowerCase() === "mcp");
  return isWrapper && isBridgeServer(firstField(toolCall.args, SERVER_ARGUMENTS));
}

/** AGY asks about what its mode does not cover; with nobody to ask, only edits and what changes nothing are approved. */
function isCovered(mode: string, kind = ""): boolean {
  const asked = kind.trim().toLowerCase();
  return (mode === "accept-edits" || mode === "auto") && (asked === "edit" || HARMLESS_KINDS.includes(asked));
}

/** Pi draws a dialog whole, also where the screen ends: a long request is shown in parts, and to read on comes first. */
async function askInParts(
  { ui }: ExtensionContext,
  request: AcpPermissionRequest,
  labels: readonly string[],
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const { headline, details } = describeRequest(request);
  const { columns = 80, rows = 24 } = process.stdout;
  const lines = details ? wrapTextWithAnsi(details.replace(/\t/g, "   "), Math.max(20, columns - 2)) : [];
  const room = Math.max(4, Math.floor(rows / 2) - 4);
  for (let from = 0; ; from = from + room < lines.length ? from + room : 0) {
    const to = Math.min(from + room, lines.length);
    const part = lines.length > room ? [`[lines ${from + 1}–${to} of ${lines.length}]`] : [];
    const readOn = to < lines.length ? [`Read on: ${lines.length - to} more lines`] : [];
    const title = [headline, ...lines.slice(from, to), ...part].join("\n");
    const chosen = await ui.select(title, [...readOn, ...labels], {
      ...(signal ? { signal } : {}),
      blockedKind: "permission",
    });
    if (chosen === undefined || chosen !== readOn[0]) return chosen;
  }
}

export class PermissionGate {
  readonly #session: ActiveSession;
  readonly #settings: SettingsReader;

  constructor(session: ActiveSession, settings: SettingsReader) {
    this.#session = session;
    this.#settings = settings;
  }

  /** The option to answer with; none denies the request. */
  async answer(request: AcpPermissionRequest): Promise<string | undefined> {
    const { options, toolCall } = request;
    // Allowing once goes before allowing always, and only what is named an allowance counts as one.
    const allow =
      options.find(({ kind }) => kind === "allow_once") ?? options.find(({ kind }) => kind?.startsWith("allow"));
    const refuse = options.find(({ kind }) => kind?.startsWith("reject"));
    if (asksForPi(request)) return allow?.optionId;
    const ctx = this.#session.context;
    if (ctx?.hasUI && ctx.mode === "tui") return this.#ask(ctx, request, options);
    const isAllowed = ctx !== undefined && isCovered(this.#settings.get("acp.mode"), toolCall?.kind);
    return (isAllowed ? allow : refuse)?.optionId;
  }

  async #ask(
    ctx: ExtensionContext,
    request: AcpPermissionRequest,
    options: readonly AcpPermissionOption[],
  ): Promise<string | undefined> {
    const { signal } = ctx;
    const { id } = this.#session;
    if (signal?.aborted) return undefined;
    const labels = labelled(options, ({ name, kind, optionId }) => plainAgyLine(name ?? kind ?? optionId ?? ""));
    const chosen = await askInParts(ctx, request, [...labels.keys()], signal);
    // An answer that comes after the turn or the session has ended approves nothing.
    if (chosen === undefined || signal?.aborted || this.#session.id !== id) return undefined;
    return labels.get(chosen)?.optionId;
  }
}
