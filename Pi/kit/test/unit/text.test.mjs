import assert from "node:assert/strict";
import test from "node:test";
import { formatKey, isShortcut, platformKey } from "../../src/keys.ts";
import { JobQueue, processState } from "../../src/process-state.ts";
import { errorMessage, formatBytes, formatDuration, plainLine, plainText, plural } from "../../src/text.ts";

test("text somebody else chose cannot steer the terminal", () => {
  assert.equal(plainLine("a\u001b]52;c;aGk=\u0007b\nc\u202ed"), "ab c d");
  assert.equal(plainText("a\r\nb\tc\u001b[2Jd\u0000"), "a\nb\tcd");
});

test("sizes, durations and counts read as people write them", () => {
  assert.deepEqual([0, 1023, 1024, 1536 * 1024].map(formatBytes), ["0 B", "1023 B", "1 KB", "1.5 MB"]);
  assert.deepEqual([999, 61_000, 3_720_000].map(formatDuration), ["999ms", "1m 1s", "1h 2m"]);
  assert.deepEqual(
    [plural(1, "task"), plural(2, "task"), plural(0, "entry", "entries")],
    ["1 task", "2 tasks", "0 entries"],
  );
  assert.deepEqual(
    [errorMessage(new Error("no")), errorMessage("text"), errorMessage(undefined, "fallback")],
    ["no", "text", "fallback"],
  );
});

test("shortcuts differ by platform and are written as each platform writes them", () => {
  assert.equal(platformKey({ mac: "ctrl+shift+v", other: "ctrl+alt+v" }, "linux"), "ctrl+alt+v");
  assert.deepEqual(
    [formatKey("ctrl+shift+v", "darwin"), formatKey("super+pageup", "win32"), formatKey("", "linux")],
    ["⌃⇧V", "Win+PageUp", ""],
  );
  assert.deepEqual(["ctrl+f12", "alt+left", "v", "hyper+v"].map(isShortcut), [true, true, false, false]);
});

test("state of the process outlives a load, but not one this release cannot read", () => {
  const isSet = (value) => value instanceof Set;
  const first = processState("orbit.kit.test", () => new Set(["a"]), isSet);
  assert.equal(
    processState("orbit.kit.test", () => new Set(), isSet),
    first,
  );
  const list = processState("orbit.kit.test", () => ["fresh"], Array.isArray);
  assert.deepEqual(list, ["fresh"]);
});

test("queued jobs run one after another, also behind one that fails", async () => {
  const queue = new JobQueue();
  const order = [];
  const slow = queue.run(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    order.push("first");
    throw new Error("no");
  });
  const next = queue.run(() => void order.push("second"));
  await assert.rejects(slow, /no/);
  await next;
  assert.deepEqual(order, ["first", "second"]);
});
