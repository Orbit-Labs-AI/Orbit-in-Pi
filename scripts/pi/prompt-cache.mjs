import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { openFauxSession } from "./testkit/sdk.mjs";

/** A session as people resume it: older turns behind a compaction summary, and a message an extension added. */
function resumedSession(dir) {
  const sessions = SessionManager.create(dir, join(dir, "sessions"));
  sessions.appendMessage({ role: "user", content: "An earlier task.", timestamp: 1 });
  sessions.appendMessage({ ...fauxAssistantMessage("Done with the earlier task."), timestamp: 2 });
  const kept = sessions.appendMessage({ role: "user", content: "A task the summary keeps.", timestamp: 3 });
  sessions.appendMessage({ ...fauxAssistantMessage("Done with it."), timestamp: 4 });
  sessions.appendCompaction("The earlier task is done.", kept, 1000);
  sessions.appendCustomMessageEntry("fixture:note", "A note an extension left in the conversation.", true);
  return sessions;
}

const promptTokens = (usage) => usage.input + usage.cacheRead + usage.cacheWrite;

/**
 * What an extension does to the provider's prompt cache, seen from a real Pi session with a simulated provider: a
 * resumed conversation runs a tool, answers, and answers again.
 *
 * - `warming`: Pi's cache-warming state after the first run settled. Pi keeps the cache alive between runs only while it
 *   is `scheduled`; an extension that makes Pi rebuild its message list leaves it `inactive`.
 * - `lost`: for each request after the first, the prompt tokens of the one before that it did not read from the cache.
 *   Anything but 0 means the extension changed what the provider had already seen.
 * - `errors`: what Pi reported about the extension.
 */
export async function promptCacheReport(extensionPaths) {
  const dir = mkdtempSync(join(tmpdir(), "pi-prompt-cache-"));
  const agentDir = join(dir, "agent");
  mkdirSync(agentDir);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  let session;
  try {
    const settingsManager = SettingsManager.inMemory({
      retry: { enabled: false },
      compaction: { enabled: false },
      cacheWarming: "idle",
    });
    const opened = await openFauxSession(dir, agentDir, settingsManager, resumedSession(dir), extensionPaths);
    session = opened.session;
    const { faux, errors } = opened;
    const before = session.sessionManager.getBranch().length;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
      fauxAssistantMessage("The folder is listed."),
      fauxAssistantMessage("Still here."),
    ]);
    await session.prompt("List this folder.");
    const warming = session.cacheWarmingStatus;
    await session.prompt("Are you there?");
    const usages = session.sessionManager
      .getBranch()
      .slice(before)
      .flatMap((entry) =>
        entry.type === "message" && entry.message.role === "assistant" ? [entry.message.usage] : [],
      );
    return {
      warming: { state: warming.state, reason: warming.reason },
      lost: usages.slice(1).map((usage, index) => promptTokens(usages[index]) - usage.cacheRead),
      errors,
    };
  } finally {
    await session?.abort();
    session?.dispose();
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(dir, { recursive: true, force: true });
  }
}
