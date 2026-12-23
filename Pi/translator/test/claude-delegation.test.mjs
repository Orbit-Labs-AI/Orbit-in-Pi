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

test("Claude passes only lines the engine runs as commands through untranslated", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  h.commands = [{ name: "review" }, { name: "skill:fix" }];
  for (const text of ["/review 请检查", "/skill:fix 请修复"]) assert.deepEqual(await h.submit({ text }), { text });
  assert.equal(h.calls.filter((c) => c.operation === "input").length, 0);
  for (const text of ["/tmp 下面有什么文件？", "/看看这个目录", "/revew 请检查一下"]) await h.submit({ text });
  assert.deepEqual(
    h.calls.filter((c) => c.operation === "input").map((c) => c.text),
    ["/tmp 下面有什么文件？", "/看看这个目录", "/revew 请检查一下"],
  );
});

test(
  "Claude hands a queued prompt an interrupt abandoned mid-translation back down instead of dropping it",
  { timeout: 5000 },
  async () => {
    const h = await harness();
    const started = deferred();
    h.beforeWorker = async (req) => {
      if (req.operation === "input") {
        started.resolve();
        await new Promise(() => {});
      }
    };
    const stop = new AbortController();
    const next = Object.assign(
      async (input) => {
        next.called = true;
        h.entered.push(input);
        return { text: input.text };
      },
      { signal: stop.signal, called: false },
    );
    const pending = handler(h, "prompt.submit")(
      $(h),
      { text: "请检查", origin: { kind: "composer" }, turnId: "running" },
      next,
    );
    await started.promise;
    stop.abort(); // Stop, or Send now
    assert.deepEqual(await pending, { text: "请检查" }, "The engine keeps it queued and submits it again");
    // Cancel drops it as before.
    const own = await harness();
    const asked = deferred();
    own.beforeWorker = async (req) => {
      if (req.operation === "input") {
        asked.resolve();
        await new Promise(() => {});
      }
    };
    const dropped = own.queue();
    await asked.promise;
    await new Promise((resolve) => setTimeout(resolve, 300)); // The button shows after a moment.
    await element(await own.band(), "translation-cancel").onPress();
    assert.match((await dropped).drop, /NOT sent/);
  },
);

test("Claude's settings UserPromptSubmit hooks read the English the model reads; the typed text enters", async () => {
  const h = await harness();
  h.workerResult = translateAll;
  let seen;
  const next = Object.assign(
    async (input) => {
      next.called = true;
      h.entered.push(input);
      await handler(h, "classic.UserPromptSubmit", {})(
        $(h),
        { hook_event_name: "UserPromptSubmit", prompt: input.text },
        async (e) => {
          seen = e.prompt;
          return {};
        },
      );
      return { text: input.text };
    },
    { called: false },
  );
  await handler(h, "prompt.submit")($(h), { text: "请检查", origin: { kind: "composer" } }, next);
  assert.deepEqual([h.entered[0].text, seen], ["请检查", "Please check."]);
});

test("Claude stores an SDK prompt whose words span several text blocks as one block of English", async () => {
  const h = await harness();
  h.workerResult = (req) =>
    req.operation === "input"
      ? {
          status: "translated",
          text: "Please check the queued prompt.",
          data: {
            direction: "input",
            sessionId: req.sessionId,
            original: req.text,
            translated: "Please check the queued prompt.",
            requestId: randomUUID(),
          },
        }
      : undefined;
  const append = handler(h, "session.append", { door: "prompt" });
  const next = Object.assign(
    async (input) => {
      next.called = true;
      const message = {
        type: "user",
        role: "user",
        content: [{ type: "text", text: "请检查" }, { type: "image" }, { type: "text", text: "排队的提示" }],
      };
      await append($(h), { door: "prompt", uuid: "spread-row", message, origin: { kind: "sdk" } }, async (row) => {
        h.rows.push(row);
        return { uuid: "spread-row", message: row.message };
      });
      return { text: input.text };
    },
    { called: false },
  );
  await handler(h, "prompt.submit")($(h), { text: "请检查\n排队的提示", origin: { kind: "sdk" } }, next);
  assert.deepEqual(h.rows.at(-1).message.content, [
    { type: "image" },
    { type: "text", text: "Please check the queued prompt." },
  ]);
});

test(
  "Claude in memory-only mode gives a branch the settings set earlier in the same process",
  { timeout: 5000 },
  async () => {
    const h = await harness({ noPersist: true });
    await h.command("output", "on");
    h.workerResult = (req) =>
      req.operation === "rows" && req.sessionId === "session-b"
        ? { status: "rows", rows: [], parent: "session-a" }
        : undefined;
    h.sessionId = "session-b";
    await h.classic({
      source: "resume",
      session_id: "session-b",
      transcript_path: "/fixture/projects/-work/session-b.jsonl",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await settle();
    assert.match((await h.command("status")).text, /Output ON/);
    assert.deepEqual([h.storeReads, h.storeWrites], [[], []]);
  },
);

test(
  "Claude skips an answer another copy of the mod translated, and holds its lease while it translates one",
  { timeout: 5000 },
  async () => {
    const h = await harness({ surfaces: ["terminal"] });
    await h.command("output", "on");
    h.workerResult = (req) => (req.operation === "lease" ? { status: "done" } : undefined);
    await h.step("lease-turn", [{ uuid: "lease-row", text: "Original answer." }]);
    await h.complete("lease-turn", "Original answer.");
    await settle();
    assert.equal(outputCalls(h), 0, "A reload's old copy, still alive, translated it");
    h.workerResult = (req) => (req.operation === "lease" ? { status: "held" } : undefined);
    const closed = h.spawnClosed;
    await h.step("next-turn", [{ uuid: "next-row", text: "Another answer." }]);
    await h.complete("next-turn", "Another answer.");
    await settle();
    assert.deepEqual(
      h.calls.filter((c) => c.operation === "output").map((c) => [c.row, c.lease]),
      [["next-row", "next-turn:0"]],
    );
    assert.ok(h.spawnClosed > closed, "The lease is released once the answer is done");
  },
);

for (const name of ["AskUserQuestion", "ExitPlanMode"])
  test(`Claude translates the visible answer before ${name} settles, without touching the tool`, async () => {
    const h = await harness({ surfaces: ["desktop"] });
    await h.command("output", "on");
    const toolUses = [{ id: `toolu_${name}`, name, input: { opaque: "keep exactly" } }];
    const before = structuredClone(toolUses);
    await h.step("selection-turn", [{ uuid: "selection-row", text: "Choose how to continue." }], undefined, {
      stopReason: "tool_use",
      toolUses,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await settle();
    assert.equal(outputCalls(h), 1, "Does not wait for the selection to end the turn");
    assert.deepEqual(toolUses, before);
    assert.deepEqual(markdown(await h.render("selection-row", "Choose how to continue.")), [TRANSLATED]);
    await h.complete("selection-turn", "Choose how to continue.");
    await settle();
    assert.equal(outputCalls(h), 1, "The fallback cannot translate the same answer again");
  });

test("Claude leaves operational tool chatter and mixed selection/work steps untranslated", async () => {
  const h = await harness();
  await h.command("output", "on");
  for (const names of [["Read"], ["AskUserQuestion", "Bash"]]) {
    await h.step(names.join("-"), [{ uuid: names.join("-"), text: "Reading before deciding." }], undefined, {
      stopReason: "tool_use",
      toolUses: names.map((name) => ({ name, id: name, input: {} })),
    });
  }
  assert.equal(outputCalls(h), 0);
});

test("Claude draws translated choices above exactly one untouched question and never rewrites the selection", async () => {
  const h = await harness();
  await h.command("output", "on");
  const e = {
    tool: "AskUserQuestion",
    tool_use_id: "toolu_question",
    questions: [
      {
        question: "Which option?",
        header: "Choice",
        multiSelect: false,
        options: [
          { label: "Review", description: "Read the patch." },
          { label: "Stop", description: "Keep it unchanged." },
        ],
      },
    ],
  };
  const result = { result: { answers: { "Which option?": "Review" } } },
    original = structuredClone(e);
  assert.equal(
    await h.handler("tool.call", e)(h.$, e, async (down) => {
      assert.deepEqual(down, original);
      return result;
    }),
    result,
  );
  const render = {
    component: "AskUserQuestion",
    surface: "terminal",
    requestId: e.tool_use_id,
    props: { tool: e.tool, questions: e.questions },
  };
  const engine = { type: "engine", ref: 123 };
  await h.handler("ui.render", render)(h.$, render, async () => engine);
  await settle();
  const tree = await h.handler("ui.render", render)(h.$, render, async (down) => {
    assert.deepEqual(down, render);
    return engine;
  });
  assert.ok(JSON.stringify(tree).includes(JSON.stringify(TRANSLATED)));
  assert.deepEqual(markdown(tree), [], "Question annotations use bounded Text on older desktop engines");
  assert.equal(tree.props.children.at(-1), engine);
  assert.equal(JSON.stringify(tree).match(/"ref":123/g)?.length, 1);
  assert.deepEqual(e, original);
  assert.equal(h.calls.find((call) => call.operation === "output").row, undefined, "No invented assistant UUID");
});

const spawnTask = (h, e, signal) => {
  const hook = h.handler("agent.spawn", e),
    next = Object.assign(
      async (down) => {
        next.called = true;
        h.entered.push(down);
        return { agentId: "child-a", model: "child-model" };
      },
      { signal, called: false },
    );
  return hook(h.$, e, next).catch(() => h.recover("agent.spawn", e, next));
};
const translatedTask = (req) =>
  req.operation === "input"
    ? {
        status: "translated",
        text: "Please check `报告.md`.",
        data: {
          direction: "input",
          original: req.text,
          translated: "Please check `报告.md`.",
          requestId: "task-input",
          sessionId: req.sessionId,
        },
      }
    : undefined;

for (const extra of [{}, { background: true }, { isTeammate: true }, { parentAgentId: "parent-child" }])
  test(`Claude translates task input, not routing or permissions: ${JSON.stringify(extra)}`, async () => {
    const h = await harness();
    h.workerResult = translatedTask;
    const event = {
      tool_use_id: "toolu_agent",
      prompt: "请检查 `报告.md`。",
      description: "检查报告",
      subagentType: "Explore",
      parentModel: "parent-model",
      model: "child-model",
      background: false,
      fork: false,
      permissionMode: "plan",
      name: "scout",
      cwd: "/fixture",
      ...extra,
    };
    const before = structuredClone(event);
    await spawnTask(h, event);
    assert.deepEqual(h.entered, [{ ...before, prompt: "Please check `报告.md`." }]);
    assert.deepEqual(event, before);
    assert.equal(h.calls.filter((call) => call.operation === "input").length, 1);
    assert.equal(h.calls.find((call) => call.operation === "input").model, "child-model");
    assert.ok(h.notices.every((notice) => notice.type === "system"));
  });

for (const text of ["Inspect the report.", "请检查。\nDo not edit files."])
  test(`Claude task preview is Chinese, submitted instruction stays English, and human history stays original: ${text}`, async () => {
    const h = await harness();
    const submitted = text.startsWith("请") ? "Please inspect.\nDo not edit files." : text;
    const chinese = text.startsWith("请") ? "请检查。\n不要修改文件。" : "检查报告。";
    h.workerResult = (req, config) =>
      (!config.enabled && ["input", "task-display"].includes(req.operation)) ||
      (req.operation === "input" && !/[\p{Script=Han}]/u.test(req.text))
        ? { status: "skipped", text: req.text }
        : req.operation === "input"
          ? {
              status: "translated",
              text: submitted,
              data: {
                direction: "input",
                original: req.text,
                translated: submitted,
                submitted,
                requestId: "input",
                sessionId: req.sessionId,
              },
            }
          : req.operation === "task-display"
            ? config.enabled
              ? {
                  status: "translated",
                  text: chinese,
                  data: {
                    direction: "output",
                    inputDisplay: true,
                    original: req.text,
                    translated: chinese,
                    submitted: req.submitted,
                    requestId: "preview",
                    sessionId: req.sessionId,
                  },
                }
              : { status: "skipped", text: req.text }
            : undefined;
    const event = { tool_use_id: "english-agent", prompt: text, parentModel: "fixture" };
    await spawnTask(h, event);
    assert.equal(h.entered.at(-1).prompt, submitted);
    assert.equal(h.calls.filter((call) => call.operation === "task-display").length, 1);
    assert.equal(h.calls.find((call) => call.operation === "task-display").submitted, submitted);
    const draw = {
      component: "ToolUse",
      surface: "desktop",
      requestId: "english-agent",
      props: { tool: "Agent", tool_use_id: "english-agent" },
    };
    const native = { type: "engine", ref: 42 };
    const rendered = await h.handler("ui.render", draw)(h.$, draw, async () => native);
    assert.deepEqual(markdown(rendered), [chinese]);
    assert.equal(JSON.stringify(rendered).match(/"ref":42/g)?.length, 1);
    assert.equal(event.prompt, text);
    assert.ok(h.notices.some((row) => JSON.stringify(row).includes(JSON.stringify(text).slice(1, -1))));
    const original = "My exact English prompt.  \nKeep these bytes.";
    await h.submitStored("human-english", original);
    assert.equal((await h.renderPrompt("human-english", original)).props.text, original);
    assert.equal(h.read(), original);
    await h.command("input", "off");
    const count = h.calls.filter((call) => call.operation === "task-display").length;
    await spawnTask(h, { ...event, tool_use_id: "disabled" });
    assert.equal(h.entered.at(-1).prompt, text);
    assert.equal(
      h.calls.filter((call) => call.operation === "task-display").length,
      count + (text.startsWith("请") ? 0 : 1),
    );
  });

for (const noPersist of [false, true])
  test(`Claude remembers completed foreground children across reload and prepares a resumed send only once (memory=${noPersist})`, async () => {
    const h = await harness({ noPersist });
    h.workerResult = translatedTask;
    await spawnTask(h, { prompt: "请检查 `报告.md`。", parentModel: "fixture", tool_use_id: "initial" });
    await h.reload();
    h.agents = []; // The real host omits completed foreground agents from list().
    h.calls.length = 0;
    const e = { to: "child-a", text: "请检查 `报告.md`。", origin: { kind: "model" } };
    await h.handler("session.send", e)(h.$, e, async (down) => {
      assert.equal(down.text, "Please check `报告.md`.");
      // The engine raises spawn again, but ignores prompt rewrites on this path.
      await spawnTask(h, { prompt: down.text, parentModel: "fixture", tool_use_id: "resume" });
      return { isDelivered: true };
    });
    assert.equal(h.calls.filter((r) => r.operation === "input").length, 1);
    assert.equal(h.calls.filter((r) => r.operation === "task-display").length, 0);
    assert.equal(
      h.storeWrites.some((key) => key.includes(":child:")),
      !noPersist,
    );
    const calls = h.calls.length;
    const peer = { ...e, agentId: "other-child" };
    await h.handler("session.send", peer)(h.$, peer, async (down) => {
      assert.deepEqual(down, peer);
      return { isDelivered: true };
    });
    assert.equal(h.calls.length, calls, "Remembered identities do not translate peer messages");
  });

test("Claude previews identifiable English parent-to-child follow-ups, not peers or returned reports", async () => {
  const h = await harness();
  h.agents = [
    { id: "child-a", name: "scout" },
    { id: "nested-a", name: "nested", parentId: "child-a" },
  ];
  h.workerResult = (req) =>
    req.operation === "task-display"
      ? {
          status: "translated",
          text: "继续检查。",
          data: {
            direction: "output",
            inputDisplay: true,
            original: req.text,
            translated: "继续检查。",
            submitted: req.submitted,
            requestId: "follow-up",
            sessionId: req.sessionId,
          },
        }
      : undefined;
  for (const [to, agentId] of [
    ["scout", undefined],
    ["nested", "child-a"],
    ["scout", "nested-a"],
    ["external-session", undefined],
  ]) {
    const event = { to, agentId, text: "Continue inspecting.", origin: { kind: "model" } };
    await h.handler("session.send", event)(h.$, event, async (down) => {
      assert.deepEqual(down, event);
      return { isDelivered: true };
    });
  }
  assert.equal(h.calls.filter((call) => call.operation === "task-display").length, 2);
  const draw = {
    component: "ToolResult",
    requestId: "result",
    props: {
      tool: "Agent",
      output: { agentId: "child-a", status: "completed", content: [{ type: "text", text: "Done." }] },
    },
  };
  assert.deepEqual(markdown(await h.handler("ui.render", draw)(h.$, draw, async () => ({ type: "engine" }))), [
    "继续检查。",
  ]);
});

for (const cancel of [false, true, "worker"])
  test(`Claude English task preview failure cannot change the submitted instruction; cancellation blocks (cancel=${cancel})`, async () => {
    const h = await harness(),
      reached = deferred(),
      release = deferred(),
      stop = new AbortController();
    h.workerResult = (req) =>
      req.operation === "task-display"
        ? { status: cancel === "worker" ? "cancelled" : "failed", error: "fixture display offline" }
        : undefined;
    h.beforeWorker = async (req) => {
      if (req.operation === "task-display") {
        reached.resolve();
        await release.promise;
      }
    };
    const event = { tool_use_id: "failure", prompt: "Inspect the report." },
      pending = spawnTask(h, event, stop.signal);
    await reached.promise;
    if (cancel === true) stop.abort();
    release.resolve();
    const result = await pending;
    if (cancel) {
      assert.match(result.deny, /NOT sent/);
      assert.deepEqual(h.entered, []);
    } else {
      assert.deepEqual(h.entered, [event]);
      assert.ok(h.toasts.some((text) => /English task retained/.test(text)));
    }
  });

test("Claude refuses an unrewritable workflow task only when Input needs its translation", async () => {
  const h = await harness(),
    e = { prompt: "请检查", workflow: "fixture-workflow", parentModel: "fixture" };
  assert.match((await spawnTask(h, e)).deny, /cannot rewrite workflow/);
  assert.deepEqual(h.entered, []);
  await h.command("input", "off");
  assert.equal((await spawnTask(h, e)).agentId, "child-a");
  assert.deepEqual(h.entered, [e]);
  assert.equal(h.calls.filter((call) => call.operation === "input").length, 0);
});

test("Claude never retries downstream task or selection side effects after an error", async () => {
  const h = await harness();
  for (const [event, e] of [
    ["agent.spawn", { prompt: "An English task" }],
    ["session.send", { text: "An English follow-up", to: "child-a" }],
    ["tool.call", { tool: "AskUserQuestion", tool_use_id: "question", questions: [] }],
  ]) {
    let calls = 0;
    const next = Object.assign(
      async () => {
        next.called = true;
        calls++;
        throw new Error("Downstream failed");
      },
      { called: false },
    );
    await assert.rejects(async () => {
      try {
        return await h.handler(event, e)(h.$, e, next);
      } catch {
        return h.recover(event, e, next);
      }
    }, /Downstream/);
    assert.equal(calls, 1);
  }
});

test("Claude translates only parent-to-child follow-ups; child reports, peer messages and unknown recipients stay byte-identical", async () => {
  const h = await harness();
  h.workerResult = translatedTask;
  h.agents = [
    { id: "child-a", name: "scout" },
    { id: "nested-a", name: "nested", parentId: "child-a" },
  ];
  for (const [to, agentId, translated] of [
    ["scout", undefined, true],
    ["child-a", undefined, true],
    ["nested", "child-a", true],
    ["main", "child-a", false],
    ["scout", "nested-a", false],
    ["external-session", undefined, false],
    ["nested", undefined, false],
  ]) {
    const event = { to, agentId, text: "请检查 `报告.md`。", origin: { kind: "model" } },
      answer = { isDelivered: true };
    const result = await h.handler("session.send", event)(h.$, event, async (down) => {
      assert.deepEqual(down, { ...event, text: translated ? "Please check `报告.md`." : event.text });
      return answer;
    });
    assert.equal(result, answer);
  }
  assert.equal(h.calls.filter((call) => call.operation === "input").length, 3);
});

test("Claude task input fails closed on translation failure, cancellation and a session change", async () => {
  for (const failure of ["failed", "cancelled", "changed"]) {
    const h = await harness(),
      release = deferred(),
      reached = deferred(),
      stop = new AbortController();
    h.workerResult = (req) => (req.operation === "input" ? { status: "failed", error: "fixture offline" } : undefined);
    h.beforeWorker = async (req) => {
      if (req.operation === "input" && failure !== "failed") {
        reached.resolve();
        await release.promise;
      }
    };
    const run = spawnTask(h, { prompt: "请检查", tool_use_id: "blocked", parentModel: "model" }, stop.signal);
    if (failure !== "failed") {
      await reached.promise;
      if (failure === "cancelled") stop.abort();
      else h.sessionId = "session-b";
      release.resolve();
    }
    assert.ok((await run).deny);
    assert.deepEqual(h.entered, []);
  }
});

test("Claude parallel child reports are display-only, isolated by agent/turn, and survive reload without translating raw steps", async () => {
  const h = await harness({ surfaces: ["terminal"] });
  await h.command("output", "on");
  for (const agentId of ["child-a", "child-b"]) {
    await h.step("same-turn-id", [{ uuid: `${agentId}-row`, text: "Done." }], undefined, { agentId });
  }
  assert.equal(outputCalls(h), 0, "Use the final delivered child report, not pre-review provider text");
  const oldComplete = h.handler("turn.complete", {});
  await h.reload();
  const original = { reason: "answer", isAborted: false, answer: "Done.", turnId: "same-turn-id", agentId: "child-a" };
  const returned = { text: "Unchanged parent-visible child result" };
  assert.equal(
    await oldComplete(h.$, original, async (down) => {
      assert.deepEqual(down, original);
      return returned;
    }),
    returned,
  );
  await settle(); // The real worker's cross-copy lease is covered separately.
  await h.complete("same-turn-id", "Done.", { agentId: "child-b" });
  await settle();
  assert.deepEqual(
    h.calls.filter((call) => call.operation === "output").map((call) => [call.agentId, call.row]),
    [
      ["child-a", "child-a-row"],
      ["child-b", "child-b-row"],
    ],
  );
  await h.complete("same-turn-id", "Done.", { agentId: "child-a" });
  await settle();
  assert.equal(outputCalls(h), 2);
  assert.deepEqual(markdown(await h.render("child-a-row", "Done.")), [TRANSLATED]);
  assert.deepEqual(markdown(await h.render("child-b-row", "Done.")), [TRANSLATED]);
  const event = {
    component: "ToolResult",
    surface: "terminal",
    requestId: "toolu_agent",
    props: {
      tool: "Agent",
      output: {
        status: "completed",
        agentId: "child-a",
        content: [{ type: "text", text: "Done." }],
        usage: { output_tokens: 5 },
        metadata: "untouched",
      },
    },
  };
  const before = structuredClone(event),
    engine = { type: "engine", ref: 1 };
  const draw = await h.handler("ui.render", event)(h.$, event, async (down) => {
    assert.deepEqual(down, before);
    return engine;
  });
  assert.deepEqual(markdown(draw), [TRANSLATED]);
  assert.deepEqual(event, before);
  await h.complete("resumed-turn", "Done.", { agentId: "child-a" });
  await settle();
  assert.equal(
    h.calls.filter((call) => call.operation === "output").at(-1).row,
    undefined,
    "A previous child turn is not a row identity",
  );
});

test("Claude retries stale conditional writes for parallel selection and child state", async () => {
  const h = await harness({ surfaces: ["terminal"] }),
    missed = new Set(),
    retried = new Set();
  const set = h.$.state.set;
  h.$.state.set = async (ref, value, options) => {
    if (["pending", "handled", "tasks"].includes(ref.key)) {
      assert.equal(options?.ifVersion, 0, "Display work must not overwrite a stale dispatch snapshot");
      if (!missed.has(ref.key)) {
        missed.add(ref.key);
        return { isSet: false, version: 1 };
      }
      retried.add(ref.key);
    }
    return set(ref, value);
  };
  await h.command("output", "on");
  await Promise.all([
    h.complete("parallel-child", "A finished child report.", { agentId: "child-a" }),
    h.step("selection", [{ uuid: "question-answer", text: "Choose the next action." }], undefined, {
      toolUses: [{ name: "ExitPlanMode", input: {} }],
      stopReason: "tool_use",
    }),
  ]);
  await settle();
  assert.equal(outputCalls(h), 2);
  assert.deepEqual([...retried].sort(), ["handled", "pending", "tasks"]);
  assert.deepEqual(markdown(await h.render("question-answer", "Choose the next action.")), [TRANSLATED]);
});

test("Claude aborted child reports never translate and optional event rejection cannot disable ordinary hooks", async () => {
  const h = await harness({ unsupported: ["agent.spawn", "session.send"] });
  await h.command("output", "on");
  await h.complete("aborted-child", "Partial report.", { agentId: "child-a", isAborted: true, reason: "aborted" });
  assert.equal(outputCalls(h), 0);
  await h.step("main", [{ uuid: "main-row", text: "The main answer remains available." }]);
  assert.equal(outputCalls(h), 1);
  assert.ok(h.hasHook("prompt.submit"));
});
