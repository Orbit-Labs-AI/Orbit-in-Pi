import { expect, test } from "claude-code/testing";
import { setup, prompt, translatorCommand, ENGLISH, finish, deferred } from "./fixture.ts";

for (const options of [
  { workerThrows: true },
  { failure: true },
  { truncated: true },
  { malformed: true },
  { nonzero: true },
  { unknown: true },
]) {
  test("failure blocks before next: " + JSON.stringify(options), async ($, on) => {
    const h = setup(on, options);
    const result = await $.prompt.submit(prompt);
    expect(result.drop).toContain("Prompt NOT sent");
    expect(h.entered).toEqual([]);
  });
}

test("English and other plugin prompts bypass; input off sends exactly the original", async ($, on) => {
  const h = setup(on);
  await $.prompt.submit({ ...prompt, text: "English only" });
  await $.prompt.submit({ ...prompt, origin: { kind: "plugin", name: "other" } });
  expect(h.calls.length).toBe(0);
  await $.command.run(translatorCommand("input off"));
  const r = await $.prompt.submit(prompt);
  expect(r.text).toBe("请检查");
});

test("independent modes are keyed by the active session, including after clear/resume", async ($, on) => {
  const h = setup(on);
  await $.command.run(translatorCommand("instruction on"));
  await $.command.run(translatorCommand("output on"));
  await $.command.run(translatorCommand("input off"));
  expect(h.store.get("modes:session-a")).toEqual({
    appendLanguageInstruction: true,
    outputEnabled: true,
    enabled: false,
  });
  h.switchSession();
  const next = await $.command.run(translatorCommand("status"));
  expect(next.text).toContain("Input ON");
  expect(next.text).toContain("Output OFF");
});

test("child reports translate for display without changing turn.complete; interrupted turns stay untouched", async ($, on) => {
  const h = setup(on, { translated: true });
  const finish = { turnId: "turn", reason: "answer", answer: "Finished.", durationMs: 1, isAborted: false } as const;
  await $.command.run(translatorCommand("output on"));
  const out = await $.turn.complete({ ...finish, agentId: "child" });
  expect(out.text).toBe("Finished.");
  await $.turn.complete({ ...finish, turnId: "aborted", agentId: "child", isAborted: true, reason: "aborted" });
  await $.turn.complete({ ...finish, isAborted: true, reason: "aborted" });
  const calls = h.calls.filter((call) => call.operation === "output");
  expect(calls.length).toBe(1);
  expect(calls[0].display).toEqual({ kind: "agent", id: "child" });
});

for (const tool of ["AskUserQuestion", "ExitPlanMode"])
  test("visible answer with " + tool + " retains chunks, result and choice arguments", async ($, on) => {
    const h = setup(on, { translated: true });
    const uses = [{ id: "toolu_selection", name: tool, input: { untouched: true } }];
    on("turn.step", async function* (_, e) {
      yield { kind: "text", index: 0, text: "Choose a next step." };
      return {
        turnId: e.turnId,
        index: e.index,
        answer: "Choose a next step.",
        toolUses: uses,
        stopReason: "tool_use",
        usage: null,
      };
    });
    await $.command.run(translatorCommand("output on"));
    const stream = $.turn.step({ turnId: "selection", index: 0, model: "claude-test", messageCount: 1 });
    let chunk = await stream.next();
    expect("text" in chunk.value && chunk.value.text).toBe("Choose a next step.");
    while (!chunk.done) chunk = await stream.next();
    expect(chunk.value.toolUses).toEqual(uses);
    await $.turn.complete({ ...finish, turnId: "selection", answer: "Choose a next step." });
    expect(h.calls.filter((call) => call.operation === "output").length).toBe(1);
  });

test("agent.spawn changes only task prose and preserves the spawned child result", async ($, on) => {
  const h = setup(on, { inputTranslated: true });
  const entered = [];
  on("agent.spawn", (_, e) => {
    entered.push(e);
    return { agentId: "child", model: "sonnet" };
  });
  const event = {
    tool_use_id: "toolu_child",
    prompt: "请检查",
    description: "task",
    subagentType: "Explore",
    parentModel: "sonnet",
    provider: { plugin: "engine", tier: "core" },
    background: true,
    fork: false,
    permissionMode: "plan",
  } as const;
  const out = await $.agent.spawn(event);
  expect(out).toEqual({ agentId: "child", model: "sonnet" });
  expect(entered[0].prompt).toBe(ENGLISH);
  expect(entered[0].background).toBe(true);
  expect(entered[0].permissionMode).toBe("plan");
  expect(h.calls.filter((call) => call.operation === "input").length).toBe(1);
});

test("entirely Chinese prose bypasses the worker and metadata reads even with output enabled", async ($, on) => {
  const h = setup(on, { translated: true });
  await $.command.run(translatorCommand("output on"));
  h.calls.length = 0;
  h.reads.length = 0;
  const texts = [
    "已经是中文。",
    "  已完成，PR #3 已合并。\r\n",
    "已读取 `src/组件.ts`.",
    "汉字扩展：\u{20000}",
    "已完成：[查看 Markdown](./接口指南.md)，附 Mermaid 源文件及 SVG、PNG 图表。",
    "已保存到 iCloud Downloads；Token 用量未增加。",
  ];
  for (const [index, text] of texts.entries()) {
    const event = { ...finish, turnId: `chinese-${index}`, answer: text };
    expect((await $.turn.complete(event)).text).toBe(text);
    expect((await $.turn.complete(event)).text).toBe(text);
  }
  expect(h.calls).toEqual([]);
  expect(h.reads).toEqual([]);
  await $.turn.complete({ ...finish, turnId: "english-after-bypass" });
  expect(h.calls.filter((r) => r.operation === "output").length).toBe(1);
  // One English prose word makes an otherwise Chinese answer mixed: it is translated.
  await $.turn.complete({ ...finish, turnId: "mixed-after-bypass", answer: "已完成 API checks。" });
  expect(h.calls.filter((r) => r.operation === "output").map((r) => r.text)).toEqual([
    "Keep this answer.",
    "已完成 API checks。",
  ]);
});

test("literal-only filenames, paths and identifiers bypass both directions with zero worker or model calls", async ($, on) => {
  const h = setup(on, { translated: true });
  let completions = 0;
  on("model.complete", () => {
    completions++;
    throw new Error("Literal-only text must never reach a model");
  });
  await $.command.run(translatorCommand("output on"));
  h.calls.length = 0;
  h.reads.length = 0;
  const texts = [
    "报告.md",
    "src/组件.ts",
    "./资料/说明.md 报告.md",
    String.raw`C:\资料\报告.docx`,
    "用户表_v2 LABEL=中文",
    "`English 中文`",
  ];
  for (const [index, text] of texts.entries()) {
    expect((await $.prompt.submit({ ...prompt, text })).text).toBe(text);
    expect((await $.turn.complete({ ...finish, turnId: `literal-only-${index}`, answer: text })).text).toBe(text);
  }
  expect(h.calls).toEqual([]);
  expect(h.reads).toEqual([]);
  expect(completions).toBe(0);
});

test("literal Han bypasses input locally but does not suppress English output translation", async ($, on) => {
  const h = setup(on, { translated: true });
  const texts = [
    "Read 报告.md",
    "Read src/组件.ts",
    "Read `echo 中文`",
    'Read [guide](./资料/说明.md "中文标题")',
    "Read [[项目/计划#目标|计划]]",
    'Read "C:\\资料\\年度 报告.md"',
    "Read [Markdown](./资料/说明.md) and render Mermaid.",
  ];
  for (const text of texts) expect((await $.prompt.submit({ ...prompt, text })).text).toBe(text);
  expect(h.calls).toEqual([]);
  expect(h.reads).toEqual([]);
  for (const [index, answer] of texts.entries()) {
    expect((await $.turn.complete({ ...finish, turnId: `literal-${index}`, answer })).text).toBe(answer);
  }
  expect(h.calls.filter((r) => r.operation === "output").map((r) => r.text)).toEqual(texts);
});

test("an entirely Chinese step skips once even when turn.complete only carries its Latin last row", async ($, on) => {
  const h = setup(on, { translated: true });
  let answer = "";
  // The host runs turn.step handlers as async generators; this stub only returns its result.
  // oxlint-disable-next-line require-yield
  on("turn.step", async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: "end_turn", usage: null };
  });
  for (const lastRow of ["OK", "Mermaid", "Token"]) {
    answer = `已完成，PR #3 已合并，附 Markdown 文档。\n${lastRow}`;
    const turnId = `mixed-rows-${lastRow}`;
    for (let retry = 0; retry < 2; retry++) {
      const stream = $.turn.step({ turnId, index: 0, model: "claude-opus-5-5", messageCount: 1 });
      let step = await stream.next();
      while (!step.done) step = await stream.next();
      expect(step.value).toMatchObject({ answer, stopReason: "end_turn" });
    }
    expect((await $.turn.complete({ ...finish, turnId, answer: lastRow })).text).toBe(lastRow);
  }
  expect(h.calls).toEqual([]);
  expect(h.reads).toEqual([]);
});

test("band keyboard buttons toggle without a model call or editing the prompt", async ($, on) => {
  const h = setup(on);
  await $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });
  const ui = await $.ui.mount({
    plugin: "translator",
    component: "AbovePrompt",
    surface: "terminal",
    props: {
      hasSurvey: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 115,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
    viewport: { columns: 120, rows: 40 },
  });
  await ui.press({ key: "translation-input" });
  expect(h.store.get("modes:session-a").enabled).toBe(false);
  await ui.press({ key: "translation-output" });
  expect(h.store.get("modes:session-a").outputEnabled).toBe(true);
  await ui.press({ key: "translation-instruction" });
  expect(h.store.get("modes:session-a").appendLanguageInstruction).toBe(true);
  expect(h.entered.length).toBe(0);
  // No hotkeys: a digit typed into an empty prompt box would press them.
  for (const key of ["translation-input", "translation-instruction", "translation-output"])
    expect((await ui.find({ key })).props.hotkey).toBeUndefined();
  await ui.unmount();
});

test("status and invalid command arguments never mutate modes or start a model turn", async ($, on) => {
  const h = setup(on);
  await $.command.run(translatorCommand("input status"));
  const invalid = await $.command.run(translatorCommand("output invalid"));
  expect(invalid.text).toContain("Use on, off");
  expect(h.store.size).toBe(0);
  expect(h.entered.length).toBe(0);
});

test("no-persistence modes remain in memory and do not leak to a new session", async ($, on) => {
  const h = setup(on, { noPersist: true });
  await $.command.run(translatorCommand("input off"));
  expect((await $.command.run(translatorCommand("status"))).text).toContain("Input OFF");
  expect(h.store.size).toBe(0);
  h.switchSession();
  expect((await $.command.run(translatorCommand("status"))).text).toContain("Input ON");
});

for (const noPersist of [false, true])
  test(`overlapping independent controls commit in order (memory=${noPersist})`, async ($, on) => {
    const started = deferred(),
      releaseFirst = deferred(),
      releaseSecond = deferred();
    let emptyReads = 0;
    const h = setup(on, {
      noPersist,
      beforeConfig: async (request) => {
        if (Object.keys(request.modes).length) return;
        if (++emptyReads === 1) {
          started.resolve();
          await releaseFirst.promise;
        } else await releaseSecond.promise;
      },
    });
    const first = $.command.run(translatorCommand("input off"));
    await started.promise;
    const second = $.command.run(translatorCommand("output on"));
    await h.clock.settle();
    releaseFirst.resolve();
    await first;
    releaseSecond.resolve();
    await second;
    const status = await $.command.run(translatorCommand("status"));
    expect(status.text).toContain("Input OFF");
    expect(status.text).toContain("Output ON");
    expect(emptyReads).toBe(1);
    expect(h.store.get("modes:session-a")).toEqual(noPersist ? undefined : { enabled: false, outputEnabled: true });
    expect(h.entered).toEqual([]);
  });

for (const noPersist of [false, true])
  test(`switching sessions cancels old controls without blocking the new session (memory=${noPersist})`, async ($, on) => {
    const started = deferred(),
      release = deferred();
    let held = false;
    const h = setup(on, {
      noPersist,
      beforeConfig: async (request) => {
        if (request.sessionId === "session-a" && !held) {
          held = true;
          started.resolve();
          await release.promise;
        }
      },
    });
    const first = $.command.run(translatorCommand("input off"));
    await started.promise;
    const queued = $.command.run(translatorCommand("output on"));
    await h.clock.settle();
    h.switchSession();
    const next = await $.command.run(translatorCommand("instruction on"));
    expect(next.text).toContain("Input ON");
    expect(next.text).toContain("Instruction ON");
    expect(next.text).toContain("Output OFF");
    release.resolve();
    for (const result of await Promise.all([first, queued])) expect(result.text).toContain("session changed");
    h.switchSession("session-a");
    const original = await $.command.run(translatorCommand("status"));
    expect(original.text).toContain("Input ON");
    expect(original.text).toContain("Instruction OFF");
    expect(original.text).toContain("Output OFF");
    expect(h.store.has("modes:session-a")).toBe(false);
    if (noPersist) expect(h.reads.includes("store")).toBe(false);
  });

for (const failure of [
  { configFailureOnce: true },
  { configFailureOnce: true, noPersist: true },
  { storeFailureOnce: true },
]) {
  test("a rejected control does not poison queued updates: " + JSON.stringify(failure), async ($, on) => {
    const started = deferred(),
      release = deferred();
    let held = false;
    const h = setup(on, {
      ...failure,
      beforeConfig: async () => {
        if (!held) {
          held = true;
          started.resolve();
          await release.promise;
        }
      },
    });
    // Beneath the mod, the engine's own run of /translator (SKILL.md's text for the model).
    on("command.run", () => ({ text: "Fixture: skill text sent to the model." }));
    const first = $.command.run(translatorCommand("input off"));
    await started.promise;
    const second = $.command.run(translatorCommand("output on"));
    await h.clock.settle();
    release.resolve();
    expect((await first).text).toMatch(/^Translator: settings unavailable \(.+\)\.$/);
    const result = await second;
    expect(result.text).toContain("Input ON");
    expect(result.text).toContain("Output ON");
    expect(h.entered).toEqual([]);
    expect(h.store.get("modes:session-a")).toEqual(failure.noPersist ? undefined : { outputEnabled: true });
  });
}

test("failed output and unavailable UI retain the answer and do not retry the same turn", async ($, on) => {
  const h = setup(on, { failure: true, toastThrows: true });
  expect((await $.turn.complete(finish)).text).toBe("Keep this answer.");
  expect((await $.turn.complete(finish)).text).toBe("Keep this answer.");
  expect(h.calls.filter((r) => r.operation === "output").length).toBe(1);
  expect(h.calls.find((r) => r.operation === "output").model).toBe("claude-opus-5-5");
});

test("the worker receives the current session model on every request, following /model", async ($, on) => {
  const h = setup(on);
  await $.prompt.submit(prompt);
  h.switchModel("claude-sonnet-5-5");
  await $.prompt.submit(prompt);
  expect(h.calls.filter((r) => r.operation === "input").map((r) => r.model)).toEqual([
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ]);
});

test("an unavailable session model is left to the worker, which fails closed", async ($, on) => {
  const h = setup(on, { noModel: true });
  await $.prompt.submit(prompt);
  expect(h.calls.length).toBe(1);
  expect(h.calls[0].model).toBe(null);
});

test("native completion uses the isolated model API and failures still block input", async ($, on) => {
  const h = setup(on, { native: true });
  const requests = [];
  on("model.complete", (_, e) => {
    requests.push(e);
    return {
      value: {
        isAnswered: false,
        reason: "api-error",
        status: 503,
        error: "server_error",
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    };
  });
  const result = await $.prompt.submit(prompt);
  expect(result.drop).toContain("Prompt NOT sent");
  expect(h.entered).toEqual([]);
  expect(requests.length).toBe(1);
  expect(h.calls[0].model).toBe("claude-opus-5-5");
  expect(requests[0].model).toBe("claude-opus-5-5");
  expect(requests[0].effort).toBe("medium");
  expect(requests[0].prompt).toBe("masked source");
  expect(requests[0].system).toBe("isolated rules");
  expect(h.calls.map((r) => r.operation)).toEqual(["input", "finish"]);
});

for (const lowerCap of [false, true])
  test(`local native validation is not an API retry; cap correction is bounded (${lowerCap})`, async ($, on) => {
    const h = setup(on, { native: true });
    const requests = [];
    on("model.complete", (_, e) => {
      requests.push(e);
      return {
        deny: lowerCap ? `can produce in one reply (${requests.length === 1 ? 4096 : 1024})` : "model not allowed",
      };
    });
    const result = await $.prompt.submit(prompt);
    expect(result.drop).toContain("Prompt NOT sent");
    expect(requests.map((r) => r.maxTokens)).toEqual(lowerCap ? [32000, 4096] : [32000]);
    const response = h.calls.find((r) => r.operation === "finish").responses[0];
    expect(response.reason).toBe("local-error");
    expect(response.attempts).toBe(lowerCap ? 2 : 1);
    expect(h.entered).toEqual([]);
  });

// The worker asks again once, on another model, for a reply cut short; a third
// request (the fixture's second ask) is refused and the prompt is not sent.
for (const fallbacks of [1, 2])
  test(`a native reply cut short is asked once more of the fallback model, never a third time (${fallbacks} asks)`, async ($, on) => {
    const h = setup(on, { native: true, fallbacks });
    const requests = [];
    on("model.complete", (_, e) => {
      requests.push(e);
      return {
        value: {
          isAnswered: true,
          text: "Please che",
          usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      };
    });
    const result = await $.prompt.submit(prompt);
    expect(requests.map((r) => r.model)).toEqual(["claude-opus-5-5", "sonnet"]);
    expect(h.calls.map((r) => r.operation)).toEqual(["input", "finish", "finish"]);
    if (fallbacks === 1) {
      // The typed text enters, so the prompt history keeps it; its stored row is the English.
      expect(result.text).toBe("请检查");
      expect(h.entered.map((e) => e.text)).toEqual(["请检查"]);
    } else {
      expect(result.drop).toContain("Prompt NOT sent");
      expect(h.entered).toEqual([]);
    }
  });
