import { callsOwnTool, says } from "./agy.mjs";
import { PiWithAgy } from "./pi.mjs";

export const WORKING = {
  "worker-1": { conversation_id: "w1", role: "worker", phase: "RUNNING", model: "gemini-4-neon" },
};
export const DONE = { "worker-1": { ...WORKING["worker-1"], phase: "KILLED", killed: true } };
const IDLE = { "worker-1": { ...WORKING["worker-1"], wake_mode: "anything" } };
const swarmCall = callsOwnTool("s1", "completed", { name: "swarm", rawInput: { action: "create", title: "Audit" } });

/** A session with a Swarm that works; `after` is what its coordinator says once the turn has ended. */
export async function withSwarm(t, { after, ...options } = {}) {
  const updates = [swarmCall, says("Team started.")];
  const start = { match: "/swarm", swarm: WORKING, updates, ...(after ? { after } : {}) };
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [start] }, ...options });
  await pi.ask("first question");
  await pi.ask("/swarm audit the code");
  const conversation = pi.binding().orchSessionId;
  const members = (next) => pi.data().swarm(conversation, next);
  /** The worker sleeps, the coordinator too, and nothing has happened for a while. */
  const fallAsleep = () => {
    members({ coordinator: { conversation_id: conversation, wake_mode: "mentions" }, ...IDLE });
    pi.data().age(conversation, 3);
  };
  return { pi, conversation, members, fallAsleep };
}

export const prompts = (pi) => pi.agy.requests().filter(({ method }) => method === "session/prompt");
export const reports = (pi) => pi.conversation.filter((line) => line.startsWith("antigravity-background"));
