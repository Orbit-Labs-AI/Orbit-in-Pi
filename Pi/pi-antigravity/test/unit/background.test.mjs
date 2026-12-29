import assert from "node:assert/strict";
import test from "node:test";
import { recordingPi } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { BackgroundReplies } from "../../src/runtime/background.ts";
import { NO_TOKENS, unstoredStep } from "../../src/turns/billing.ts";

test("flushing a session delivers each burst once, claims its usage once and ignores unowned conversations", (t) => {
  const { pi, messages } = recordingPi();
  const turn = { id: "agy-1", accountId: "antigravity-2" };
  const claims = [];
  const pending = [unstoredStep({ ...NO_TOKENS, input: 73 }, 0, "gemini-4-neon")];
  const billed = [];
  const replies = new BackgroundReplies({
    host: { pi, session: { is: (id) => id === "pi-1" } },
    conversations: { holding: (id) => (id === turn.id ? [{ piSessionId: "pi-1" }] : []) },
    turns: {
      claimSteps(...args) {
        claims.push(args);
        return pending.splice(0);
      },
    },
    usage: { outOfTurn: (_pi, _agy, steps) => billed.push(steps.length), turnSettled() {} },
    swarms: { speaker: () => ({ name: "coordinator" }) },
  });
  t.after(() => replies.dispose());
  const say = (delta, conversation = turn) => replies.push(conversation, { type: "text_delta", delta });
  say("unowned", { ...turn, id: "unknown" });
  say("first");
  replies.flush("pi-2");
  assert.deepEqual(claims, []);
  replies.flush("pi-1");
  replies.flush("pi-1");
  say("second");
  replies.flush("pi-1");
  assert.deepEqual(claims, Array(2).fill(["pi-1", turn.id, turn.accountId]));
  assert.deepEqual(billed, [1, 0]);
  assert.deepEqual(
    messages.map(({ message }) => [message.details.from.name, message.details.usage.input]),
    [
      ["coordinator", 73],
      ["coordinator", 0],
    ],
  );
});
