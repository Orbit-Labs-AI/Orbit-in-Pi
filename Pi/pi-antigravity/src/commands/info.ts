import { UsageError } from "../kit/command/hub.ts";
import type { ModelCatalogEntry } from "../models/types.ts";
import { needConversation, type CommandCall } from "./call.ts";

const counted = (value: number): string => value.toLocaleString("en-US");
const share = (part: number, whole: number): string => `${(whole > 0 ? (part / whole) * 100 : 0).toFixed(1)}%`;

function modelLine(
  account: string,
  { id, displayName, efforts, isOrchestrator, contextWindow, pricing }: ModelCatalogEntry,
): string {
  const kind = efforts ? ` [${efforts.join("/")}]` : isOrchestrator ? " [orchestrator]" : "";
  const price = [pricing.input, pricing.output, pricing.cacheRead].map((dollars) => `$${dollars}`).join("/");
  return `  ${account}/${id} — ${displayName}${kind} · ${Math.round(contextWindow / 1024)}Ki ctx · ${price}`;
}

export function models(call: CommandCall): void {
  const { accounts, catalog } = call.runtime;
  const active = accounts.active(call.ctx.model?.provider)?.id ?? accounts.nextId();
  const { ids } = accounts;
  const note = ids.length
    ? `Accounts: ${ids.join(", ")} (each has the same models under its own provider id).`
    : `Sign in via /login → Antigravity (AGY) · add account to use them as ${active}.`;
  call.say(
    [
      "Antigravity Models (select with Pi's /model and /thinking):",
      ...catalog.entries.map((entry) => modelLine(active, entry)),
      ...(ids.length === 1 ? [] : [note]),
    ].join("\n"),
  );
}

export function context(call: CommandCall): void {
  const conversation = needConversation(call.conversation);
  const used = call.telemetry(conversation).readContextBreakdown(conversation.id, call.binding?.lastContextWindow);
  const id = conversation.id.slice(0, 8);
  if (!used) throw new UsageError(`AGY has not stored a step of conversation ${id} yet.`);
  const { occupancyTokens: held, contextWindow, compactionLimit, compactionCount } = used;
  call.say(
    [
      `AGY Context (${id})`,
      `  model:       ${used.model}`,
      `  occupancy:   ${counted(held)} / ${counted(contextWindow)} (${share(held, contextWindow)})`,
      `  compaction:  ${counted(held)} / ${counted(compactionLimit)} (${share(held, compactionLimit)}, ${compactionCount} compactions)`,
      `  steps:       ${used.stepCount}`,
      `  tokens:      in=${counted(used.inputTokens)} cacheR=${counted(used.cacheReadTokens)} cacheW=${counted(used.cacheWriteTokens)} out=${counted(used.outputTokens)} (reasoning=${counted(used.reasoningTokens)})`,
      `  cache hit:   ${share(used.cacheHitRate, 1)} · API equiv cost: $${used.costUsd.toFixed(4)}`,
    ].join("\n"),
  );
}

export function commandList(call: CommandCall): void {
  const { availableCommands: offered = [], activeProfile = "strict" } = call.binding ?? {};
  const lines = offered.map(({ name, description }) => `  /${name}${description ? ` — ${description}` : ""}`);
  call.say(
    lines.length
      ? [`Live ACP Commands (${lines.length}, profile: ${activeProfile}):`, ...lines].join("\n")
      : "Live ACP Commands: (none received yet — send a turn, and AGY lists them)",
  );
}
