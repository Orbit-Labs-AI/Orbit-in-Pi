function lastReply(sessions) {
  for (let id = sessions.getLeafId(); id;) {
    const entry = sessions.getEntry(id);
    if (entry?.type === "message") {
      if (entry.message.role === "assistant") return entry;
      if (entry.message.role !== "toolResult") return undefined;
    }
    id = entry?.parentId;
  }
  return undefined;
}

// A turn_end or agent_before_settle listener disables idle prompt-cache warming (earendil-works/pi#10956).
export function createStoredAnswers(translate) {
  let replied = false;
  const stored = (ctx) => {
    if (!replied) return undefined;
    replied = false;
    let entry;
    try {
      entry = lastReply(ctx.sessionManager);
    } catch {
      return undefined;
    } // An invalidated context.
    if (!entry) return undefined;
    const { stopReason } = entry.message;
    return translate(
      {
        outcome: ["aborted", "error"].includes(stopReason) ? stopReason : "completed",
        message: entry.message,
        messageEntryId: entry.id,
      },
      ctx,
    );
  };
  return {
    messageEnd: (event) => {
      if (event.message?.role === "assistant") replied = true;
    },
    // One-shot sessions may exit before a detached translation finishes.
    turnStart: (_event, ctx) => {
      const shown = stored(ctx);
      return ctx.hasUI ? undefined : shown;
    },
    agentEnd: (_event, ctx) => stored(ctx),
  };
}
