import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { UsageError } from "../kit/command/hub.ts";
import { currentConversation } from "../sessions/binding.ts";
import { savedConversations } from "./agy-cli.ts";
import { NO_CONVERSATION, type CommandCall } from "./call.ts";

const STATUS = "antigravity-waiting";

/** Runs what the user may wait for; Escape stops it, which the footer says. */
async function untilEscape<T>(
  { ui, mode }: ExtensionContext,
  status: string,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stop = new AbortController();
  if (mode !== "tui") return run(stop.signal);
  ui.setStatus(STATUS, status);
  const ignore = ui.onTerminalInput((data) => {
    if (!matchesKey(data, "escape")) return undefined;
    stop.abort();
    return { consume: true };
  });
  try {
    return await run(stop.signal);
  } finally {
    ignore();
    ui.setStatus(STATUS, undefined);
  }
}

/** Asks in a fork of the conversation, which neither the question nor the answer joins. */
export async function btw(call: CommandCall): Promise<void> {
  const { text: question, ctx, runtime, piSessionId, binding } = call;
  if (!question) throw new UsageError("Usage: /agy btw <question>");
  const conversation = currentConversation(binding);
  const text = `Side question; answer briefly from what this conversation already contains, without tools:\n${question}`;
  const answered = await untilEscape(ctx, "Side question to AGY · Esc stops it", async (signal) => {
    const turn =
      conversation &&
      (await runtime.turns.askAside(piSessionId, {
        conversation,
        cwd: ctx.cwd,
        promptBlocks: [{ type: "text", text }],
        signal,
      }));
    if (!turn) return undefined;
    let answer = "";
    for (let next = await turn.next(); next; next = await turn.next()) {
      if (next.type === "text_delta") answer += next.delta;
      else if (next.type === "bridge_call") next.call.reject(new Error("Side questions cannot run tools."));
    }
    return { answer: answer.trim(), ...(await turn.outcome) };
  });
  if (!answered) throw new UsageError(NO_CONVERSATION);
  if (answered.status === "aborted") {
    call.say("Side question stopped.");
    return;
  }
  const { answer, error } = answered;
  const said = answer || (error ? `(no answer: ${error})` : "(no answer)");
  runtime.display.notice(piSessionId, `btw: ${question}\n${said}`, ctx.isIdle());
}

/** Shortens the session's conversation; with flags, or without a conversation, the ones AGY has saved on disk. */
export async function compact(call: CommandCall): Promise<void> {
  const { ctx, runtime, binding, words } = call;
  const isOnAgy = runtime.accounts.has(ctx.model?.provider);
  if (words.length || (!isOnAgy && !binding)) {
    await savedConversations(call, ["compact", ...words]);
    return;
  }
  if (binding?.activeProfile === "orchestration" && runtime.commands.offers("orchestration", "compact")) {
    await runtime.commands.run("/compact", ctx);
    return;
  }
  // The codemode-only conversation mirrors Pi's transcript and has no /compact of its own.
  ctx.compact();
  call.say("Compacting with Pi; the next AGY turn starts from the summary.");
}

export async function unbind(call: CommandCall): Promise<void> {
  const isAll = call.words[0]?.toLowerCase() === "all";
  await call.runtime.events.unbind(isAll ? undefined : call.piSessionId);
  call.say(
    isAll
      ? "Forgot the AGY conversations of every Pi session."
      : "Forgot this Pi session's AGY conversations; the next turn starts a new one.",
  );
}
