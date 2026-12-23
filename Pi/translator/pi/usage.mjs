import { randomUUID } from "node:crypto";

// Translation usage must remain separate from Pi’s native totals.
export const USAGE_ENTRY_TYPE = "orbit.translator.usage.v1";
const COUNTS = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"];
const COSTS = ["input", "output", "cacheRead", "cacheWrite", "total"];
const DIRECTIONS = ["input", "output", "subagent"];
const number = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const name = (value) => typeof value === "string" && value.trim().length > 0;

// Unknown usage is not a zero charge.
export function numericUsage(value) {
  if (!value || !COUNTS.every((key) => number(value[key])) || !COSTS.every((key) => number(value.cost?.[key])))
    return null;
  const usage = Object.fromEntries(COUNTS.map((key) => [key, value[key]]));
  for (const key of ["reasoning", "cacheWrite1h"]) {
    if (value[key] === undefined) continue;
    if (!number(value[key])) return null;
    usage[key] = value[key];
  }
  usage.cost = Object.fromEntries(COSTS.map((key) => [key, value.cost[key]]));
  return usage;
}

export function usageReceipts(entries) {
  const receipts = new Map();
  for (const entry of entries) {
    const data = entry?.data;
    if (
      entry?.type !== "custom" ||
      entry.customType !== USAGE_ENTRY_TYPE ||
      data?.version !== 1 ||
      data.nativeAccounting !== false ||
      !name(data.requestId) ||
      !name(data.provider) ||
      !name(data.model) ||
      !name(data.status) ||
      !DIRECTIONS.includes(data.direction) ||
      receipts.has(data.requestId)
    )
      continue;
    receipts.set(data.requestId, { ...data, usage: numericUsage(data.usage) });
  }
  return [...receipts.values()];
}

const termination = (signal) =>
  signal?.aborted ? (signal.reason?.message === "Translation timed out" ? "timeout" : "cancelled") : undefined;
const responseStatus = (response, signal) =>
  termination(signal) ??
  (response?.rawStopReason === "refusal"
    ? "refused"
    : response?.stopReason === "stop"
      ? "completed"
      : response?.stopReason === "aborted"
        ? "cancelled"
        : response?.stopReason === "length" || response?.stopReason === "toolUse"
          ? "incomplete"
          : "error");

export function createUsageAccounting(pi) {
  let generation = 0,
    closed = false;
  const active = new Set(),
    unsaved = new Map();
  const current = (attempt) => {
    try {
      return (
        !closed &&
        attempt.owner === generation &&
        attempt.ctx.sessionManager === attempt.manager &&
        attempt.manager.getSessionId() === attempt.sessionId &&
        (attempt.leaf === null || attempt.manager.getBranch().some((entry) => entry.id === attempt.leaf))
      );
    } catch {
      return false;
    }
  };
  const finish = (attempt, status, response) => {
    if (!active.delete(attempt)) return; // Exactly one immutable receipt per invocation.
    if (!current(attempt)) return; // No append API exists for an abandoned owner.
    const data = {
      version: 1,
      requestId: attempt.requestId,
      provider: name(response?.provider) ? response.provider : attempt.provider,
      model: name(response?.model) ? response.model : attempt.model,
      usage: numericUsage(response?.usage),
      status,
      direction: attempt.direction,
      nativeAccounting: false,
    };
    try {
      pi.appendEntry(USAGE_ENTRY_TYPE, data);
    } catch {
      // A failed append can still have reached Pi’s in-memory tree. Never repeat the model call.
      unsaved.set(data.requestId, { manager: attempt.manager, sessionId: attempt.sessionId, data });
      try {
        const warning = "Translator usage receipt could not be saved; usage may be lost on reload or exit.";
        if (attempt.ctx.hasUI) attempt.ctx.ui.notify(warning, "warning");
        else process.stderr.write(warning + "\n");
      } catch {
        /* No UI. */
      }
    }
  };
  return {
    async complete(ctx, model, context, options, direction) {
      options.signal?.throwIfAborted();
      const manager = ctx.sessionManager;
      const registry = ctx.modelRegistry;
      const attempt = {
        ctx,
        manager,
        sessionId: manager.getSessionId(),
        leaf: manager.getLeafId(),
        owner: generation,
        requestId: randomUUID(),
        provider: model.provider,
        model: model.id,
        direction,
        signal: options.signal,
      };
      if (!current(attempt)) throw new Error("Session changed before translation request");
      active.add(attempt);
      try {
        const response = await registry.streamSimple(model, context, options).result();
        // A rejected or cancelled reply can still report usage.
        finish(attempt, responseStatus(response, options.signal), response);
        return response;
      } catch (error) {
        finish(attempt, termination(options.signal) ?? "error");
        throw error;
      }
    },
    invalidate() {
      // After navigation no late receipt may be written into the new session.
      for (const attempt of active) finish(attempt, "interrupted");
      generation++;
    },
    dispose() {
      this.invalidate();
      closed = true;
    },
    summary(ctx) {
      const manager = ctx.sessionManager,
        sessionId = manager.getSessionId();
      const failed = [...unsaved.values()].filter((item) => item.manager === manager && item.sessionId === sessionId);
      // Abandoned branches incurred costs too.
      const receipts = usageReceipts([
        ...manager.getEntries(),
        ...failed.map(({ data }) => ({ type: "custom", customType: USAGE_ENTRY_TYPE, data })),
      ]);
      const pending = [...active].filter((item) => item.manager === manager && item.sessionId === sessionId);
      const lines = ["Translator auxiliary usage — whole session, separate from Pi native totals"];
      for (const direction of DIRECTIONS) {
        const rows = receipts.filter((row) => row.direction === direction),
          known = rows.filter((row) => row.usage !== null);
        const total = (key) => known.reduce((sum, row) => sum + row.usage[key], 0);
        const cost = known.reduce((sum, row) => sum + row.usage.cost.total, 0);
        lines.push(
          `${direction}: ${rows.length} attempts · ${total("totalTokens")} reported tokens (input ${total("input")}, output ${total("output")}, cache read ${total("cacheRead")}, write ${total("cacheWrite")}) · $${cost.toFixed(6)} reported cost · ${rows.length - known.length} unreported`,
        );
      }
      const statuses = new Map();
      for (const row of receipts) statuses.set(row.status, (statuses.get(row.status) ?? 0) + 1);
      if (statuses.size)
        lines.push("Attempt outcomes: " + [...statuses].map(([status, count]) => `${status} ${count}`).join(" · "));
      lines.push(
        `Awaiting provider usage: ${pending.length} (${pending.filter((item) => item.signal?.aborted).length} cancelled/timed out); persistence warnings: ${failed.length}.`,
      );
      lines.push(
        "Unreported is unknown, not free. Completed means a provider reply, not an accepted translation. Skips/cache hits add no attempts.",
      );
      lines.push(
        "Receipts use Pi session persistence only: before the first conversation message and with --no-session they are memory-only. No usage sidecar or legacy backfill.",
      );
      return lines.join("\n");
    },
  };
}
