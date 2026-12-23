import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  TRANSLATED,
  deferred,
  harness,
  markdown,
  element,
  settle,
  outputCalls,
  handler,
  $,
  translateAll,
} from "./fixtures/claude-hooks.mjs";

// A prompt typed while a turn runs is translated at once, but next() returns when
// it is queued: the engine stores it later, folded into the running turn as a
// queued_command row (Ctrl+X Ctrl+S, or Enter at a tool boundary), or as the
// next turn's own prompt row.
const inputResult =
  (requestId, original = "请检查", translated = "Please check.") =>
  (req) =>
    req.operation === "input"
      ? {
          status: "translated",
          text: translated,
          data: { direction: "input", sessionId: req.sessionId, original, translated, requestId },
        }
      : undefined;

const shows = async (h, uuid, text, origin) => JSON.stringify(await h.renderPrompt(uuid, text, origin));

test("Claude draws the original under a prompt folded into the running turn, and links that row", async () => {
  const h = await harness();
  const requestId = randomUUID();
  h.workerResult = inputResult(requestId);
  assert.deepEqual(await h.queue(), { text: "请检查" }, "The queue holds the typed text");
  assert.equal(h.drawn(), 0, "Nothing is stored while the prompt waits in the queue");
  await h.folded("folded-row", "请检查");
  assert.ok(
    h.read().includes("\nPlease check.\n") && !h.read().includes("请检查"),
    "The folded row the model reads holds the English",
  );
  const drawn = await shows(h, "folded-row", "Please check.");
  assert.ok(drawn.includes("请检查") && drawn.includes("Translator · Input · original · display only"), drawn);
  await settle();
  assert.ok(
    h.calls.some((c) => c.operation === "link" && c.row === "folded-row" && c.requestId === requestId),
    "Linked for resume",
  );
  assert.equal(
    (await h.renderPrompt("later-row", "Please check.")).type,
    "original",
    "A translation is placed under one row only",
  );
});

test("Claude draws the original under a prompt queued behind a turn and stored as the next prompt", async () => {
  const h = await harness();
  const requestId = randomUUID();
  h.workerResult = inputResult(requestId, "排队的提示", "The queued prompt.");
  await h.queue("排队的提示");
  await h.storedPrompt("next-turn-row", "排队的提示");
  assert.equal(h.read(), "The queued prompt.");
  assert.ok((await shows(h, "next-turn-row", "The queued prompt.")).includes("排队的提示"));
  await settle();
  assert.ok(h.calls.some((c) => c.operation === "link" && c.row === "next-turn-row" && c.requestId === requestId));
});

test("Claude matches a waiting translation only on whole lines of a stored row", async () => {
  const h = await harness();
  h.workerResult = inputResult(randomUUID());
  await h.queue();
  await h.storedPrompt("longer-row", "请检查 Then summarize the logs.");
  await h.folded("quoted-row", 'Never "请检查" again');
  assert.equal(h.drawn(), 0, "Part of another prompt is not this prompt");
  assert.ok(
    h.rows.every((row) => !row.message.content[0].text.includes("Please check.")),
    "and is never rewritten",
  );
  await h.storedPrompt("exact-row", "  请检查  \n\nA context block the engine added.");
  assert.equal(h.read(), "  Please check.  \n\nA context block the engine added.");
  assert.ok((await shows(h, "exact-row", "Please check.")).includes("请检查"));
});

test("Claude still draws a waiting original under the person's row that shows exactly its English", async () => {
  const h = await harness();
  h.workerResult = inputResult(randomUUID());
  await h.queue();
  // A stored row in a shape this version does not recognize: the drawing falls
  // back to the row that shows exactly the translation, a prompt the person sent.
  assert.ok((await shows(h, "unrecognized-row", "Please check.")).includes("请检查"));
  assert.equal(
    (await h.renderPrompt("notification-row", "Please check.", { kind: "task-notification" })).type,
    "original",
  );
  assert.equal((await h.renderPrompt("other-row", "Please check again.")).type, "original");
});

test("Claude failure originals remain immediate without a delivered user row", async () => {
  const h = await harness();
  h.workerResult = (req) =>
    req.operation === "input"
      ? {
          status: "failed",
          error: "Fixture failure",
          data: {
            direction: "input",
            original: "请检查",
            error: "Prompt NOT sent: Fixture failure",
            requestId: randomUUID(),
          },
        }
      : undefined;
  assert.match((await h.queue()).drop, /Prompt NOT sent/);
  assert.equal(h.entered.length, 0);
  assert.equal(h.notices.length, 1);
  assert.match(JSON.stringify(h.notices[0]), /请检查.*Prompt NOT sent/);
});

test("Claude forgets a translated prompt that was never stored", async () => {
  const h = await harness();
  h.workerResult = inputResult(randomUUID());
  h.dropNext = true;
  assert.ok((await h.queue()).drop, "A plugin below dropped the prompt");
  await settle();
  await h.storedPrompt("later-row", "请检查");
  assert.equal(h.read(), "请检查", "A prompt dropped below leaves nothing to rewrite a later row with");
  assert.equal(h.drawn(), 0);
  assert.equal((await h.renderPrompt("later-row", "请检查")).type, "original");
});

test("Claude keeps a mid-turn prompt's original through a reload of the module", async () => {
  const h = await harness();
  const requestId = randomUUID();
  h.workerResult = inputResult(requestId);
  await h.queue();
  await h.reload(); // The translator was updated while the prompt waited in the queue.
  await h.folded("row-after-reload", "请检查");
  assert.ok(h.read().includes("\nPlease check.\n"), "The new copy rewrites the row");
  assert.ok((await shows(h, "row-after-reload", "Please check.")).includes("请检查"));
  await settle();
  assert.ok(h.calls.some((c) => c.operation === "link" && c.row === "row-after-reload" && c.requestId === requestId));
});

test("Claude translates and draws an answer once when the module reloads mid-turn", async () => {
  const h = await harness();
  await h.command("output", "on");
  await h.turnStart("reload-turn");
  // The old copy runs the provider step; the files change while it streams, so
  // the new copy stores the reply rows and receives turn.complete.
  await h.step("reload-turn", [{ uuid: "reply-row", text: "Original answer." }], undefined, {
    beforeRows: () => h.reload(),
  });
  await h.complete("reload-turn", "Original answer.");
  assert.equal(outputCalls(h), 1, "One translation, not one per copy");
  assert.deepEqual(markdown(await h.render("reply-row", "Original answer.")), [TRANSLATED]);
  await settle();
  assert.ok(
    h.calls.some((c) => c.operation === "link" && c.row === "reply-row"),
    "Linked for resume",
  );
});

test("Claude draws an answer whose provider step ran in a copy replaced before it translated", async () => {
  const h = await harness();
  await h.command("output", "on");
  await h.turnStart("replaced-turn");
  await h.reload();
  await h.append({
    door: "response",
    uuid: "replaced-row",
    message: { type: "assistant", content: [{ type: "text", text: "Original answer." }] },
  });
  await h.complete("replaced-turn", "Original answer.");
  assert.equal(outputCalls(h), 1);
  assert.deepEqual(markdown(await h.render("replaced-row", "Original answer.")), [TRANSLATED]);
});

test("Claude never places an answer under a reply row of an earlier turn", async () => {
  const h = await harness();
  await h.command("output", "on");
  await h.append({
    door: "response",
    uuid: "earlier-row",
    message: { type: "assistant", content: [{ type: "text", text: "Original answer." }] },
  });
  await h.turnStart("synthetic-turn");
  await h.complete("synthetic-turn", "Original answer.");
  assert.equal(outputCalls(h), 1, "The answer is translated for its notice");
  assert.equal(h.drawn(), 0, "but drawn under no row: the earlier turn's row is not this answer's");
});

test("Claude keeps memory-only session settings through a reload of the module", async () => {
  const h = await harness({ noPersist: true });
  await h.command("output", "on");
  await h.reload();
  assert.match((await h.command("status")).text, /Output ON/);
  assert.deepEqual([h.storeReads, h.storeWrites], [[], []], "Memory-only settings never touch the persistent store");
});

test("Claude has no turn.abort hook: an abort of any turn never cancels a translation", async () => {
  const h = await harness();
  assert.equal(h.hasHook("turn.abort"), false);
});

test(
  "Claude translates an answer after its turn where a surface draws it: the turn ends at once, an interrupt leaves it, and it is drawn when done",
  { timeout: 5000 },
  async () => {
    const h = await harness({ surfaces: ["terminal"] });
    await h.command("output", "on");
    const translating = deferred(),
      release = deferred();
    h.beforeWorker = async (req) => {
      if (req.operation === "output") {
        translating.resolve();
        await release.promise;
      }
    };
    const stop = new AbortController();
    const answer = await h.step("detached-turn", [{ uuid: "detached-row", text: "Original answer." }], stop.signal);
    assert.equal(answer, "Original answer.", "The step returns its result unchanged");
    assert.equal(outputCalls(h), 0, "It starts once the turn completes, whose dispatch an interrupt does not end");
    await h.complete("detached-turn", "Original answer.");
    await translating.promise;
    stop.abort(); // The person interrupts, or a later turn starts.
    assert.equal(h.drawn(), 0, "Not drawn yet");
    release.resolve();
    await settle();
    assert.deepEqual(markdown(await h.render("detached-row", "Original answer.")), [TRANSLATED]);
    assert.equal(h.notices.length, 1);
    assert.deepEqual(
      h.states.get(JSON.stringify(["session-a", "translator", "pending", "session:session-a"])),
      [],
      "Nothing left pending",
    );
  },
);

test("Claude Cancel still stops an answer translated after its turn", { timeout: 5000 }, async () => {
  const h = await harness({ surfaces: ["terminal"], native: true });
  const asked = deferred(),
    release = deferred();
  h.completeModel = async () => {
    asked.resolve();
    await release.promise;
    return { isAnswered: true, text: "Late success" };
  };
  await h.step("cancel-turn", [{ uuid: "cancel-row", text: "Original answer." }]);
  await h.complete("cancel-turn", "Original answer.");
  await asked.promise;
  await element(await h.band(), "translation-cancel").onPress();
  release.resolve();
  await settle();
  assert.equal(h.drawn(), 0);
  assert.deepEqual(h.notices, []);
  assert.equal(element(await h.band(), "translation-cancel"), undefined);
});

test("Claude resumes an answer whose translation a reload ended", { timeout: 5000 }, async () => {
  const h = await harness({ surfaces: ["terminal"] });
  await h.command("output", "on");
  const never = deferred();
  h.beforeWorker = async (req) => {
    if (req.operation === "output" && !h.reloaded) await never.promise;
  };
  await h.step("reload-turn", [{ uuid: "pending-row", text: "Original answer." }]);
  await h.complete("reload-turn", "Original answer.");
  await settle();
  h.reloaded = true; // The old copy's work ended with it; the new copy runs session.start.
  await h.reload();
  await settle();
  assert.deepEqual(markdown(await h.render("pending-row", "Original answer.")), [TRANSLATED]);
  assert.equal(
    h.calls.filter((c) => c.operation === "output" && c.row === "pending-row").length,
    2,
    "Asked again by the new copy",
  );
});

test(
  "Claude in-process /resume loads the session it switches to, once its id is current",
  { timeout: 5000 },
  async () => {
    const h = await harness();
    h.workerResult = (req) =>
      req.operation === "rows"
        ? {
            status: "rows",
            rows: req.sessionId === "session-b" ? [{ row: "b-1", direction: "output", translated: "完成。" }] : [],
          }
        : undefined;
    await h.start();
    // classic.SessionStart runs while $.session.id() still names the old session.
    const e = { source: "resume", session_id: "session-b", transcript_path: "/fixture/projects/-work/session-b.jsonl" };
    await h.classic(e);
    setTimeout(() => {
      h.sessionId = "session-b";
    }, 50);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle();
    assert.ok(
      h.calls.some((c) => c.operation === "rows" && c.sessionId === "session-b"),
      "The switched-to session is restored",
    );
    assert.ok(JSON.stringify(await h.render("b-1", "Done.")).includes("完成。"));
    assert.equal(await h.hint(), "  Translator · Input", "The band and hint show the new session's settings");
  },
);

const HAN = /[一-鿿]/u;

test("Claude stores a row the engine joined from two queued prompts in English, and draws both originals in the order sent", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  await h.queue("请检查");
  await h.queue("请检查日志");
  await h.folded("joined-row", "请检查\n请检查日志");
  assert.ok(h.read().includes("\nPlease check.\nPlease check the logs.\n") && !HAN.test(h.read()), h.read());
  const drawn = await shows(h, "joined-row", "Please check.\nPlease check the logs.");
  assert.ok(drawn.includes("请检查\\n\\n请检查日志"), drawn);
});

test("Claude stores an idle prompt's row in English even when a hook below changed its text", async () => {
  for (const [below, stored] of [
    [(text) => `Re: ${text} (urgent)`, "Re: Please check. (urgent)"],
    [(text) => `${text}\n\nSent from my phone`, "Please check.\n\nSent from my phone"],
    [(text) => `${text} /tmp/日志.txt`, "Please check. /tmp/日志.txt"],
    // Chinese prose would remain around the swapped text: all of it gives way.
    [() => "请检查一下", "Please check."],
  ]) {
    const h = await harness();
    h.workerResult = translateAll;
    await h.submitStored("changed-row", "请检查", below);
    assert.deepEqual(
      h.entered.map((e) => e.text),
      ["请检查"],
    );
    assert.equal(h.read(), stored);
    assert.ok((await shows(h, "changed-row", h.read())).includes("请检查"));
    assert.deepEqual(h.toasts, []);
  }
});

test("Claude warns when the stored row of an idle prompt took no English, and only then", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  await h.submitStored("context-row", "请检查", () => "<system-reminder>Only context.</system-reminder>");
  assert.equal(h.toasts.length, 1);
  assert.match(h.toasts[0], /could not be stored in English; the model may read it as typed/);
  // A copy that did not store the row (a reload during the translation) never warns.
  assert.deepEqual(await h.submit({ text: "请检查" }), { text: "请检查" });
  assert.equal(h.toasts.length, 1);
});

test("Claude translates only the person's words of a prompt the desktop app wrapped in context blocks", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  const head = "<system-reminder>\nExample reminder. 中文提醒\n</system-reminder>\n",
    tail = "\n<widget_context_hint>宽度 400</widget_context_hint>";
  await h.submitStored("wrapped-row", `${head}请检查${tail}`);
  assert.deepEqual(
    h.calls.filter((c) => c.operation === "input").map((c) => c.text),
    ["请检查"],
  );
  assert.equal(h.read(), `${head}Please check.${tail}`, "Context blocks stay as the app wrote them");
});

test("Claude passes command lines, meta prompts and prompts not of the person through as typed", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  for (const e of [
    { text: "/review 请检查" },
    { text: "/translator 中文" },
    { text: "请检查", isMeta: true },
    { text: "请检查", command: "review" },
    { text: "请检查", origin: { kind: "task-notification" } },
    { text: "请检查", origin: { kind: "plugin", asUser: false } },
  ]) {
    assert.deepEqual(await h.submit(e), { text: e.text }, JSON.stringify(e));
  }
  assert.equal(h.calls.filter((c) => c.operation === "input").length, 0);
  // A path is not a command; a plugin's prompt sent as the person's own is the person's.
  for (const e of [{ text: "/tmp/日志.txt 里有错误" }, { text: "请检查", origin: { kind: "plugin", asUser: true } }])
    await h.submit(e);
  assert.deepEqual(
    h.calls.filter((c) => c.operation === "input").map((c) => c.text),
    ["/tmp/日志.txt 里有错误", "请检查"],
  );
});

test("Claude translates an answer cut at the output cap with its continuation, once, under its last row", async () => {
  const h = await harness();
  await h.command("output", "on");
  await h.turnStart("cut-turn");
  await h.step("cut-turn", [{ uuid: "part-1", text: "First half" }], undefined, { stopReason: "max_tokens" });
  assert.equal(outputCalls(h), 0, "A cut answer waits for its continuation");
  await h.step("cut-turn", [{ uuid: "part-2", text: "second half." }], undefined, { index: 1 });
  await h.complete("cut-turn", "second half.");
  assert.deepEqual(
    h.calls.filter((c) => c.operation === "output").map((c) => [c.text, c.row]),
    [["First half\nsecond half.", "part-2"]],
  );
  // A turn that ends on the cut shows what came.
  await h.turnStart("cut-only");
  await h.step("cut-only", [{ uuid: "only-row", text: "Cut answer" }], undefined, {
    stopReason: "model_context_window_exceeded",
  });
  await h.complete("cut-only", "Cut answer");
  assert.deepEqual(h.calls.filter((c) => c.operation === "output").at(-1).row, "only-row");
  assert.equal(outputCalls(h), 2);
});

test("Claude skips a refused step and translates each answer of a turn a Stop hook continues", async () => {
  const h = await harness();
  await h.command("output", "on");
  await h.turnStart("stop-turn");
  await h.step("stop-turn", [{ uuid: "refused-row", text: "I cannot continue." }], undefined, {
    stopReason: "refusal",
  });
  assert.equal(outputCalls(h), 0);
  await h.step("stop-turn", [{ uuid: "answer-1", text: "Done." }], undefined, { index: 1 });
  await h.step("stop-turn", [{ uuid: "answer-2", text: "Done." }], undefined, { index: 2 }); // A Stop hook continued the turn.
  await h.complete("stop-turn", "Done.");
  assert.deepEqual(
    h.calls.filter((c) => c.operation === "output").map((c) => c.row),
    ["answer-1", "answer-2"],
    "turn.complete adds nothing",
  );
});

test(
  "Claude ties a fork that names no parent to the session whose rows it draws, and takes its settings",
  { timeout: 5000 },
  async () => {
    const h = await harness();
    h.store.set("modes:session-old", { outputEnabled: true });
    h.workerResult = (req) =>
      req.operation !== "rows"
        ? undefined
        : req.seen?.includes("parent-row")
          ? {
              status: "rows",
              parent: "session-old",
              rows: [
                { row: "parent-row", direction: "input", original: "请检查", translated: "Please check." },
                { row: "parent-answer", direction: "output", translated: "完成。" },
              ],
            }
          : { status: "rows", rows: [], orphan: true };
    await h.classic({
      source: "fork",
      session_id: h.sessionId,
      transcript_path: `/fixture/projects/-work/${h.sessionId}.jsonl`,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await settle();
    // The rows drawn together without a drawing are asked about in one call.
    await h.renderPrompt("unrelated-row", "Hello.");
    await h.renderPrompt("parent-row", "Please check.");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    const asks = () => h.calls.filter((c) => c.operation === "rows" && c.seen);
    assert.deepEqual(
      asks().map((c) => [c.seen, c.workspace, c.fork]),
      [[["unrelated-row", "parent-row"], "-work", true]],
    );
    assert.ok((await shows(h, "parent-row", "Please check.")).includes("请检查"));
    assert.deepEqual(markdown(await h.render("parent-answer", "Done.")), ["完成。"]);
    assert.match(
      (await h.command("status")).text,
      /Output ON/,
      "The fork takes the settings of the session it continues",
    );
    await h.renderPrompt("later-row", "More.");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(asks().length, 1, "Once tied, no more asks");

    // An ordinary session never asks.
    const plain = await harness();
    await plain.start();
    await plain.renderPrompt("some-row", "Hello.");
    await plain.render("some-answer", "Hi.");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(plain.calls.filter((c) => c.seen).length, 0);
  },
);

test("Claude sends the English down for a prompt with an image typed while a turn runs, and still draws its original", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  const submit = (attachments) =>
    new Promise((resolve) => {
      const next = Object.assign(
        async (input) => {
          next.called = true;
          h.entered.push(input);
          return { text: input.text };
        },
        { called: false },
      );
      resolve(
        handler(h, "prompt.submit")(
          $(h),
          { text: "请检查", origin: { kind: "composer" }, turnId: "running", attachments },
          next,
        ),
      );
    });
  await submit([{ type: "image", mediaType: "image/png" }]);
  assert.equal(
    h.entered.at(-1).text,
    "Please check.",
    "The engine keeps no rewrite of a folded row that carries media",
  );
  await h.folded("image-row", "Please check.");
  assert.ok((await shows(h, "image-row", "Please check.")).includes("请检查"));
  await submit([{ type: "document", mediaType: "application/pdf" }]);
  assert.equal(h.entered.at(-1).text, "请检查", "A document keeps the typed text: its folded row takes the rewrite");
});

test("Claude warns, and draws nothing, when the engine kept no rewrite of a prompt's row", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  await h.queue();
  const event = {
    door: "delivery",
    uuid: "kept-row",
    origin: { kind: "composer" },
    message: { type: "attachment", name: "queued_command", role: "user", content: [{ type: "text", text: "请检查" }] },
  };
  await handler(h, "session.append", event)($(h), event, async () => ({ uuid: "kept-row", message: event.message }));
  assert.match(h.toasts.at(-1), /could not be stored in English/);
  assert.equal(h.drawn(), 0);
});

test(
  "Claude loads a session again on every visit: the engine empties $.state when a session ends",
  { timeout: 5000 },
  async () => {
    const h = await harness();
    h.workerResult = (req) =>
      req.operation === "rows"
        ? { status: "rows", rows: [{ row: "a-1", direction: "output", translated: "完成。" }] }
        : undefined;
    await h.start();
    await settle();
    const rowsAsks = () => h.calls.filter((c) => c.operation === "rows").length;
    assert.equal(rowsAsks(), 1);
    await handler(h, "session.end", {})($(h), {}, async () => ({}));
    h.states.clear(); // What the engine does at a session end.
    await h.resume();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await settle();
    assert.equal(rowsAsks(), 2, "/clear then /resume back, or /branch then /resume back, restores it again");
    assert.deepEqual(markdown(await h.render("a-1", "Done.")), ["完成。"]);
  },
);
