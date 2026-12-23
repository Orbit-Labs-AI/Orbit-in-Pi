import { expect, mock, test } from "claude-code/testing";
import { setup, prompt, translatorCommand, ENGLISH, TRANSLATED, INPUT_TRACE, finish, deferred } from "./fixture.ts";

const reply = ($, text: string, extra: { requestId?: string; isSummary?: true } = {}) =>
  $.ui.mount({
    plugin: "translator",
    surface: "terminal",
    component: "AssistantMessage",
    requestId: extra.requestId,
    props: { text, isFirstOfReply: true, ...(extra.isSummary && { isSummary: true }) },
    viewport: { columns: 100, rows: 30 },
  });
// The desktop app draws rows from its own copy, under ids of its own (see register.js).
const appReply = ($, requestId: string, text: string) =>
  $.ui.mount({
    plugin: "translator",
    surface: "desktop",
    component: "AssistantMessage",
    requestId,
    props: { text, isFirstOfReply: true },
    viewport: { columns: 100, rows: 30 },
  });
const appPrompt = ($, requestId: string, text: string) =>
  $.ui.mount({
    plugin: "translator",
    surface: "desktop",
    component: "UserMessage",
    requestId,
    props: { text, origin: { kind: "sdk" }, isExpanded: true },
    viewport: { columns: 100, rows: 30 },
  });

test("reply rendering ignores legacy text keys, including another answer sharing its last row", async ($, on) => {
  setup(on);
  let published = false;
  const reads = [];
  // Model state left by an older mod: the unsafe last-row text key must never
  // be used. The real-host fixture covers publishing by actual provider UUID.
  on("state.get", (_, e) => {
    reads.push(e.id);
    return {
      value: {
        value:
          e.id.startsWith("text:") || (published && e.id === "row:b-last") ? { translated: TRANSLATED } : undefined,
        version: 1,
      },
    };
  });
  const answer = await reply($, "Done.", { requestId: "b-last" });
  const other = await reply($, "Done.", { requestId: "a-last" });
  expect(await answer.find({ type: "Markdown" })).toBeUndefined();
  published = true;
  await answer.redraw();
  await other.redraw();
  expect((await answer.find({ type: "Markdown" }))?.props.text).toBe(TRANSLATED);
  expect(await answer.find({ text: "Existing band" })).toBeDefined();
  expect(await answer.find({ text: "Translator · Output · display only" })).toBeDefined();
  expect(await other.find({ type: "Markdown" })).toBeUndefined();
  expect(reads.every((id) => id.startsWith("row:"))).toBe(true);
  await answer.unmount();
  const summary = await reply($, "Done.", { requestId: "b-last", isSummary: true });
  expect(await summary.find({ type: "Markdown" })).toBeUndefined();
});

test("a synthetic final step without a stored row is translated once but never matched by text", async ($, on) => {
  const h = setup(on, { translated: true });
  // The host runs turn.step handlers as async generators; this stub only returns its result.
  // oxlint-disable-next-line require-yield
  on("turn.step", async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "Step answer.",
      toolUses: [],
      stopReason: "end_turn",
      usage: null,
    };
  });
  const answer = await reply($, "Step answer.");
  const stream = $.turn.step({ turnId: "step-turn", index: 0, model: "claude-opus-5-5", messageCount: 1 });
  let step = await stream.next();
  while (!step.done) step = await stream.next();
  expect(step.value).toMatchObject({ answer: "Step answer.", stopReason: "end_turn" }); // relayed unchanged
  expect(await answer.find({ type: "Markdown" })).toBeUndefined();
  await $.turn.complete({ ...finish, turnId: "step-turn", answer: "Step answer." });
  expect(h.calls.filter((r) => r.operation === "output").length).toBe(1);
});

test("a failed output translation draws nothing under the answer", async ($, on) => {
  setup(on, { failure: true });
  const answer = await reply($, "Keep this answer.");
  await $.turn.complete(finish);
  expect(await answer.find({ type: "Markdown" })).toBeUndefined();
});

test("a reply of several text rows is translated once, by its step, not again by turn.complete", async ($, on) => {
  const h = setup(on, { translated: true });
  // The host runs turn.step handlers as async generators; this stub only returns its result.
  // oxlint-disable-next-line require-yield
  on("turn.step", async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "First part.\nStep answer.",
      toolUses: [],
      stopReason: "end_turn",
      usage: null,
    };
  });
  const stream = $.turn.step({ turnId: "rows-turn", index: 0, model: "claude-opus-5-5", messageCount: 1 });
  while (!(await stream.next()).done) {
    /* no chunks from this stub */
  }
  // turn.complete carries only the last text row of the reply.
  await $.turn.complete({ ...finish, turnId: "rows-turn", answer: "Step answer." });
  expect(h.calls.filter((r) => r.operation === "output").map((r) => r.text)).toEqual(["First part.\nStep answer."]);
});

test("a failing /translator answers for itself and never reaches the engine run that would send SKILL.md to the model", async ($, on) => {
  setup(on, { configFailureOnce: true });
  let reached = false;
  on("command.run", () => {
    reached = true;
    return { text: "Fixture: skill text sent to the model." };
  });
  const failed = await $.command.run(translatorCommand("status"));
  expect(failed.text).toContain("Translator: settings unavailable (");
  expect(reached).toBe(false);
  expect((await $.command.run(translatorCommand("status"))).text).toContain("Translator: Input ON");
});

// SKILL.md lists /translator in the desktop app's menu for a session that has not
// started; once it runs, Claude Code refuses the mod's own registration of that name.
const REFUSED = '"/translator" refused: it is the user\'s /translator';
for (const surface of ["terminal", "desktop"] as const)
  test(`${surface}: under SKILL.md's /translator, a refused registration still loads settings and restores rows`, async ($, on) => {
    const h = setup(on, { registerDeny: REFUSED, surfaces: surface === "desktop" ? ["desktop"] : [] });
    h.store.set("modes:session-a", { outputEnabled: true });
    await $.session.start({ cwd: "/work", surface, isInteractive: surface === "terminal" });
    await h.clock.settle();
    expect(h.registered).toEqual(["translator"]);
    expect(h.calls.map((r) => r.operation).filter((op) => op !== "history")).toEqual(["config", "rows"]);
    const band = await $.ui.mount({
      plugin: "translator",
      component: "AbovePrompt",
      surface,
      props: {
        hasSurvey: false,
        isWorking: false,
        maxRows: 10,
        bodyColumns: 115,
        scroll: { offset: 0, bodyRows: 10 },
        view: {},
      },
      viewport: { columns: 120, rows: 50 },
    });
    expect((await band.findAll({ type: "Button" })).map((b) => b.props.label)).toEqual([
      "Input: ON",
      "Instruction: OFF",
      "Output: ON",
    ]);
    expect((await $.command.run(translatorCommand("status"))).text).toContain(
      "Translator: Input ON · Instruction OFF · Output ON",
    );
    await $.command.run(translatorCommand(""));
    expect(h.opened.map((pane) => pane.id)).toEqual(["translation-settings"]);
    expect(h.logs).toEqual([]);
    await band.unmount();
  });

test("any other failed registration goes to the debug log, and settings still load", async ($, on) => {
  const h = setup(on, { registerDeny: "fixture: command registry unavailable" });
  await $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });
  await h.clock.settle();
  expect(h.calls.map((r) => r.operation).filter((op) => op !== "history")).toEqual(["config", "rows"]);
  expect(h.logs).toHaveLength(1);
  expect(h.logs[0].to).toBe("debug");
  expect(h.logs[0].text).toContain("Translator: /translator was not registered: ");
  expect(h.logs[0].text).toContain("fixture: command registry unavailable");
});

test("only /translator is registered; its native Pane and band immediately reflect each other", async ($, on) => {
  const h = setup(on);
  await $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });
  expect(h.registered).toEqual(["translator"]);
  await $.command.run(translatorCommand(""));
  expect(h.opened[0]).toMatchObject({
    id: "translation-settings",
    title: "Translator settings",
    focus: true,
    closeOnEscape: true,
  });
  const pane = await $.ui.mount({
    plugin: "translator",
    component: "Pane",
    requestId: "translation-settings",
    surface: "terminal",
    props: {
      title: "Translator settings",
      isFocused: true,
      bodyColumns: 76,
      placement: "inline",
      scroll: { offset: 0, bodyRows: 18 },
      view: {},
    },
    viewport: { columns: 120, rows: 50 },
  });
  const band = await $.ui.mount({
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
    viewport: { columns: 120, rows: 50 },
  });
  const shown = async (key: string) => (await pane.find({ key: `${key}-value` }))?.text;
  // Every control is a hotkey row: no Tab ring, no dropdowns.
  expect((await pane.findAll({ type: "Button" })).map((b) => [b.props.label, b.props.hotkey])).toEqual([
    ["Input", "1"],
    ["Instruction", "2"],
    ["Output", "3"],
    ["Model", "m"],
    ["Thinking", "t"],
    ["Model ID", "i"],
    ["Done", undefined],
  ]);
  expect(await pane.findAll({ type: "Select" })).toEqual([]);
  expect(await shown("settings-input")).toBe("ON");
  await pane.press({ key: "settings-input" });
  expect(await shown("settings-input")).toBe("OFF");
  expect((await band.find({ key: "translation-input" })).props.label).toBe("Input: OFF");
  await band.press({ key: "translation-instruction" });
  expect(await shown("settings-instruction")).toBe("ON");
  await pane.input({ key: "settings-model-id", text: "claude-opus-5-5[1m]" });
  for (const level of ["high", "xhigh", "max"]) {
    await pane.press({ key: "settings-thinking" });
    expect(await shown("settings-thinking")).toBe(level);
  }
  await $.command.run(translatorCommand("output on"));
  expect(await shown("settings-output")).toBe("ON");
  expect((await band.find({ key: "translation-output" })).props.label).toBe("Output: ON");
  expect(h.store.get("modes:session-a")).toEqual({
    enabled: false,
    appendLanguageInstruction: true,
    translatorModel: "claude-opus-5-5[1m]",
    thinkingLevel: "max",
    outputEnabled: true,
  });
  await pane.press({ key: "settings-model" });
  expect(await shown("settings-model")).toBe("follow");
  await pane.press({ key: "settings-model" });
  expect(await shown("settings-model")).toBe("haiku");
  await pane.input({ key: "settings-model-id", text: "bad model extra" });
  expect(h.store.get("modes:session-a").translatorModel).toBe("haiku");
  expect((await pane.find({ key: "settings-message" }))?.text).toMatch(/single alias or full model ID/);
  expect(h.entered).toEqual([]);
  expect(h.calls.every((r) => ["config", "rows", "history"].includes(r.operation))).toBe(true);
  await pane.press({ key: "settings-close" });
  await pane.unmount();
  await band.unmount();
});

test("the short status rides on the prompt hint, never a pinned warning line", async ($, on) => {
  const h = setup(on);
  await $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });
  const hint = await $.ui.mount({
    plugin: "translator",
    component: "PromptHint",
    surface: "terminal",
    props: { isDraft: false, isWorking: false, hint: "? for shortcuts" },
    viewport: { columns: 120, rows: 50 },
  });
  expect(JSON.stringify(await hint.drawn())).toContain('? for shortcuts  Translator · Input"');
  await $.command.run(translatorCommand("output on"));
  expect(JSON.stringify(await hint.drawn())).toContain("Translator · Input + Output");
  await $.command.run(translatorCommand("input off"));
  await $.command.run(translatorCommand("output off"));
  expect(JSON.stringify(await hint.drawn())).toContain('? for shortcuts  Translator · off"');
  expect(h.statuses).toEqual([]);
  await hint.unmount();
});

for (const direction of ["input", "output"])
  test(`band key 4 cancels a pending native ${direction} completion without publishing its late reply`, async ($, on) => {
    const h = setup(on, { native: true });
    const started = deferred(),
      release = deferred();
    on("model.complete", async () => {
      started.resolve();
      await release.promise;
      return {
        value: {
          isAnswered: true,
          text: "Late translation",
          usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      };
    });
    const pending = direction === "input" ? $.prompt.submit(prompt) : $.turn.complete(finish);
    await started.promise;
    const band = await $.ui.mount({
      plugin: "translator",
      component: "AbovePrompt",
      surface: "terminal",
      props: {
        hasSurvey: false,
        isWorking: true,
        maxRows: 10,
        bodyColumns: 115,
        scroll: { offset: 0, bodyRows: 10 },
        view: {},
      },
      viewport: { columns: 120, rows: 40 },
    });
    expect((await band.find({ key: "translation-cancel" })).props.hotkey).toBeUndefined();
    await band.press({ key: "translation-cancel" });
    const result = await pending;
    if (direction === "input") expect("drop" in result && result.drop).toContain("Prompt NOT sent");
    else expect(result.text).toBe("Keep this answer.");
    release.resolve();
    await h.clock.settle();
    expect(h.entered).toEqual([]);
    expect(h.calls.some((r) => r.operation === "finish")).toBe(false);
    expect(await band.find({ key: "translation-cancel" })).toBeUndefined();
    await band.unmount();
  });

// A prompt typed while a turn runs: prompt.submit returns once it is queued, and
// the engine stores it later, folded into the running turn as a queued_command
// row or as the next turn's prompt row; a translated prompt appends its notice
// through the kit's session.append.
const userRow = ($, requestId: string, text: string, kind = "composer") =>
  $.ui.mount({
    plugin: "translator",
    surface: "terminal",
    component: "UserMessage",
    requestId,
    props: { text, origin: { kind }, isExpanded: false },
    viewport: { columns: 100, rows: 30 },
  });
const folded = (text: string) => ({
  type: "attachment" as const,
  name: "queued_command",
  role: "user" as const,
  content: [
    {
      type: "text" as const,
      text: `<system-reminder>\nThe user sent a new message while you were working:\n${text}\n\nThis is how Claude Code surfaces messages the user sends mid-turn.\n</system-reminder>`,
    },
  ],
});

test("a remote row showing the original prompt is handed the English the model read, with the original under it", async ($, on) => {
  const { prompts: shown } = setup(on);
  const SENT = `${ENGLISH}\n\nAnswer in English.`;
  on("state.get", (_, e) => ({
    value: {
      value: e.id === "row:prompt-row" ? { original: "请检查", translated: ENGLISH, submitted: SENT } : undefined,
      version: 1,
    },
  }));
  const app = await appPrompt($, "prompt-row", "请检查");
  expect(shown.at(-1)).toBe(SENT);
  expect(await app.find({ text: "请检查" })).toBeDefined();
  expect(await app.find({ text: "Translator · Input · original · display only" })).toBeDefined();
  await app.unmount();
  // What surrounds the original stays where it is. A row showing the English
  // already (the terminal's stored row, a resumed app session) is left alone, and
  // so is a longer prompt that starts the same way.
  for (const [draw, text, drawn] of [
    [appPrompt, "[Image #1]\n请检查", `[Image #1]\n${SENT}`],
    [userRow, SENT, SENT],
    [appPrompt, SENT, SENT],
    [appPrompt, "请检查一下", "请检查一下"],
  ] as const) {
    const row = await draw($, "prompt-row", text);
    expect(shown.at(-1)).toBe(drawn);
    expect(await row.find({ text: "请检查" })).toBeDefined();
    await row.unmount();
  }
});

test("an answer under a remote surface's own id is drawn only under the block showing the reply row's text", async ($, on) => {
  setup(on);
  const reads = [];
  on("state.get", (_, e) => {
    reads.push(e.id);
    return {
      value: {
        value: ["row:msg_a-t0", "row:msg_a-t1"].includes(e.id)
          ? { translated: TRANSLATED, text: "Keep this answer." }
          : undefined,
        version: 1,
      },
    };
  });
  expect((await (await appReply($, "msg_a-t1", "Keep this answer.")).find({ type: "Markdown" }))?.props.text).toBe(
    TRANSLATED,
  );
  // The other way of counting names another block of the same message, even one
  // whose text is part of the reply row's.
  for (const text of ["Let me check first.", "Keep this"]) {
    const other = await appReply($, "msg_a-t0", text);
    expect(await other.find({ type: "Markdown" })).toBeUndefined();
    await other.unmount();
  }
  // Drawing reads a row's record by its id only, never by text; a remote surface's first draw also loads the session.
  expect(reads.every((id) => id.startsWith("row:") || id.startsWith("session:"))).toBe(true);
});

test("a failed pass for a remote surface is tried again by a later draw, 30 seconds on, and a pass that ran is not repeated", async ($, on) => {
  const h = setup(on, {
    rowsFailures: 1,
    rows: [{ row: "reply-row", direction: "output", original: "Keep this answer.", translated: TRANSLATED }],
    surfaceIds: { "reply-row": { ids: ["msg_a-t0"], text: "Keep this answer." } },
  });
  const asks = (operation: string) => h.calls.filter((r) => r.operation === operation).length;
  const draw = async (requestId: string) => {
    const row = await appReply($, requestId, "Keep this answer.");
    await h.clock.settle();
    return row;
  };
  await (await draw("first-block")).unmount();
  await (await draw("second-block")).unmount();
  expect([asks("rows"), asks("ids")]).toEqual([1, 0]);
  await h.clock.advance(30000);
  const answer = await draw("msg_a-t0");
  await answer.redraw();
  expect((await answer.find({ type: "Markdown" }))?.props.text).toBe(TRANSLATED);
  await (await draw("later-block")).unmount();
  expect([asks("rows"), asks("ids")]).toEqual([2, 1]);
});

test("rows restored with a remote surface attached get its ids then, and its first draw asks no more", async ($, on) => {
  const h = setup(on, {
    surfaces: ["desktop"],
    rows: [{ row: "reply-row", direction: "output", original: "Keep this answer.", translated: TRANSLATED }],
    surfaceIds: { "reply-row": { ids: ["msg_a-t0"], text: "Keep this answer." } },
  });
  await $.session.start({ cwd: "/work", surface: "desktop", isInteractive: false });
  await h.clock.settle();
  const answer = await appReply($, "msg_a-t0", "Keep this answer.");
  await h.clock.settle();
  expect((await answer.find({ type: "Markdown" }))?.props.text).toBe(TRANSLATED);
  expect(h.calls.filter((r) => ["rows", "ids"].includes(r.operation)).map((r) => r.operation)).toEqual(["rows", "ids"]);
});

test("the first row a remote surface draws gives the rows linked so far the ids it draws them under", async ($, on) => {
  const h = setup(on, {
    rows: [
      { row: "reply-row", direction: "output", original: "Keep this answer.", translated: TRANSLATED },
      { row: "folded-row", direction: "input", original: "请检查", translated: ENGLISH, submitted: ENGLISH },
    ],
    surfaceIds: {
      "reply-row": { ids: ["msg_a-t0", "msg_a-t1"], text: "Keep this answer." },
      "folded-row": { ids: ["sent-id"] },
    },
  });
  // The terminal draws rows under their own ids: nothing to ask.
  await reply($, "Keep this answer.", { requestId: "reply-row" });
  await h.clock.settle();
  expect(h.calls.some((r) => r.operation === "ids")).toBe(false);
  const answer = await appReply($, "msg_a-t0", "Keep this answer.");
  await h.clock.settle();
  await answer.redraw();
  expect((await answer.find({ type: "Markdown" }))?.props.text).toBe(TRANSLATED);
  expect(await (await appPrompt($, "sent-id", ENGLISH)).find({ text: "请检查" })).toBeDefined();
  await h.clock.settle();
  expect(h.calls.filter((r) => r.operation === "ids").map((r) => r.rows)).toEqual([["reply-row", "folded-row"]]);
});

for (const door of ["delivery", "attachment"] as const)
  test(`a prompt typed mid-turn shows its original under its queued_command row (door ${door})`, async ($, on) => {
    const h = setup(on, { inputTranslated: true });
    mock.session(on);
    expect((await $.prompt.submit({ ...prompt, turnId: "running-turn" })).text).toBe("请检查");
    // The queue holds the typed text; the row it is folded into reaches the model in English.
    const stored = await $.session.append({
      door,
      origin: { kind: "composer" },
      uuid: "queued-row",
      message: folded("请检查"),
    });
    expect(stored.message.content[0].text).toBe(folded(ENGLISH).content[0].text);
    const row = await userRow($, "queued-row", ENGLISH);
    expect(await row.find({ text: "请检查" })).toBeDefined();
    expect(await row.find({ text: "Translator · Input · original · display only" })).toBeDefined();
    expect(h.calls.filter((r) => r.operation === "link").map((r) => [r.row, r.requestId])).toEqual([
      ["queued-row", INPUT_TRACE],
    ]);
    // Placed once: a later row with the same English is somebody else's.
    expect(await (await userRow($, "later-row", ENGLISH)).find({ text: "请检查" })).toBeUndefined();
  });

test("a prompt queued behind a turn shows its original under the prompt row stored when it runs", async ($, on) => {
  const h = setup(on, { inputTranslated: true });
  mock.session(on);
  await $.prompt.submit({ ...prompt, turnId: "running-turn" });
  const stored = await $.session.append({
    door: "prompt",
    origin: { kind: "composer" },
    uuid: "next-turn-row",
    message: { type: "user", role: "user", content: [{ type: "text", text: "请检查" }] },
  });
  expect(stored.message.content[0].text).toBe(ENGLISH);
  expect(await (await userRow($, "next-turn-row", ENGLISH)).find({ text: "请检查" })).toBeDefined();
  expect(h.calls.filter((r) => r.operation === "link").map((r) => r.row)).toEqual(["next-turn-row"]);
});

test("a waiting original is drawn only under a prompt row showing exactly its English", async ($, on) => {
  setup(on, { inputTranslated: true });
  mock.session(on);
  await $.prompt.submit({ ...prompt, turnId: "running-turn" });
  expect(await (await userRow($, "unrecognized-row", ENGLISH)).find({ text: "请检查" })).toBeDefined();
  expect(
    await (await userRow($, "notification-row", ENGLISH, "task-notification")).find({ text: "请检查" }),
  ).toBeUndefined();
  expect(await (await userRow($, "longer-row", `${ENGLISH} Then stop.`)).find({ text: "请检查" })).toBeUndefined();
});

test("an answer is drawn under this turn's last reply row when no step of this copy noted it", async ($, on) => {
  const h = setup(on, { translated: true });
  mock.session(on);
  on("turn.start", (_, e) => ({ turnId: e.turnId }));
  await $.command.run(translatorCommand("output on"));
  await $.session.append({
    door: "response",
    origin: { kind: "model", model: "claude-opus-5-5" },
    uuid: "earlier-row",
    message: { type: "assistant", role: "assistant", content: [{ type: "text", text: "Keep this answer." }] },
  });
  await $.turn.start({ turnId: "final-turn", text: "" });
  // A synthetic answer of this turn never takes an earlier turn's row.
  await $.turn.complete(finish);
  expect(
    await (await reply($, "Keep this answer.", { requestId: "earlier-row" })).find({ type: "Markdown" }),
  ).toBeUndefined();
  await $.turn.start({ turnId: "next-turn", text: "" });
  await $.session.append({
    door: "response",
    origin: { kind: "model", model: "claude-opus-5-5" },
    uuid: "reply-row",
    message: { type: "assistant", role: "assistant", content: [{ type: "text", text: "Keep this answer." }] },
  });
  await $.turn.complete({ ...finish, turnId: "next-turn" });
  expect(
    (await (await reply($, "Keep this answer.", { requestId: "reply-row" })).find({ type: "Markdown" }))?.props.text,
  ).toBe(TRANSLATED);
  expect(h.calls.filter((r) => r.operation === "output").length).toBe(2);
});

test("with a remote surface attached, a prompt folded mid-turn and an answer get its ids once the transcript holds them", async ($, on) => {
  const h = setup(on, {
    inputTranslated: true,
    translated: true,
    surfaces: ["desktop"],
    storedAfter: 1,
    surfaceIds: { "queued-row": { ids: ["sent-id"] }, "reply-row": { ids: ["msg_a-t0"], text: "Keep this answer." } },
  });
  mock.session(on);
  on("turn.start", (_, e) => ({ turnId: e.turnId }));
  await $.command.run(translatorCommand("output on"));
  expect((await $.prompt.submit({ ...prompt, turnId: "running-turn" })).text).toBe("请检查");
  await $.session.append({
    door: "delivery",
    origin: { kind: "composer" },
    uuid: "queued-row",
    message: folded("请检查"),
  });
  await h.clock.settle();
  // The first ask comes before the engine has written the row, which is drawn by
  // its English meanwhile; the next ask finds it.
  const queued = await appPrompt($, "sent-id", ENGLISH);
  expect(await queued.find({ text: "请检查" })).toBeDefined();
  await h.clock.advance(500);
  await queued.redraw();
  expect(await queued.find({ text: "请检查" })).toBeDefined();
  // Its id is known now: another row showing the same English is somebody else's.
  expect(await (await appPrompt($, "other-id", ENGLISH)).find({ text: "请检查" })).toBeUndefined();
  await $.turn.start({ turnId: "next-turn", text: "" });
  await $.session.append({
    door: "response",
    origin: { kind: "model", model: "claude-opus-5-5" },
    uuid: "reply-row",
    message: { type: "assistant", role: "assistant", content: [{ type: "text", text: "Keep this answer." }] },
  });
  await $.turn.complete({ ...finish, turnId: "next-turn" });
  await h.clock.settle();
  expect((await (await appReply($, "msg_a-t0", "Keep this answer.")).find({ type: "Markdown" }))?.props.text).toBe(
    TRANSLATED,
  );
  expect(h.calls.filter((r) => r.operation === "ids").map((r) => r.rows)).toEqual([
    ["queued-row"],
    ["queued-row"],
    ["reply-row"],
  ]);
});

// A long step can keep the engine from writing a folded row for minutes, past the
// asks that follow its delivery: the row keeps its original, drawn by its English,
// and gets its id when a step ends.
test("a prompt folded into a long step keeps its original until the transcript holds its row, then gets its id when a step ends", async ($, on) => {
  const h = setup(on, {
    inputTranslated: true,
    surfaces: ["desktop"],
    storedAfter: 8,
    surfaceIds: { "queued-row": { ids: ["sent-id"] } },
  });
  mock.session(on);
  // The host runs turn.step handlers as async generators; this stub only returns its result.
  // oxlint-disable-next-line require-yield
  on("turn.step", async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "",
      toolUses: [{ id: "tool-1", name: "Bash", input: {} }],
      stopReason: "tool_use",
      usage: null,
    };
  });
  await $.prompt.submit({ ...prompt, turnId: "running-turn" });
  await $.session.append({
    door: "delivery",
    origin: { kind: "composer" },
    uuid: "queued-row",
    message: folded("请检查"),
  });
  const queued = await appPrompt($, "sent-id", ENGLISH);
  expect(await queued.find({ text: "请检查" })).toBeDefined();
  // Drawn from the app's own copy of what it sent, the row gets the English too.
  const own = await appPrompt($, "own-copy-id", "请检查");
  expect(h.prompts.at(-1)).toBe(ENGLISH);
  expect(await own.find({ text: "请检查" })).toBeDefined();
  for (let ask = 1; ask < 8; ask++) await h.clock.advance(500);
  await h.clock.settle();
  expect(h.calls.filter((r) => r.operation === "ids").length).toBe(8);
  await queued.redraw();
  expect(await queued.find({ text: "请检查" })).toBeDefined();
  const stream = $.turn.step({ turnId: "running-turn", index: 1, model: "claude-opus-5-5", messageCount: 2 });
  while (!(await stream.next()).done) {
    /* no chunks from this stub */
  }
  await h.clock.settle();
  expect(h.calls.filter((r) => r.operation === "ids").length).toBe(9);
  await queued.redraw();
  expect(await queued.find({ text: "请检查" })).toBeDefined();
  expect(await (await appPrompt($, "other-id", ENGLISH)).find({ text: "请检查" })).toBeUndefined();
});

test("identical English folded from different originals draws no original under an id not known yet, as in Pi", async ($, on) => {
  setup(on, { inputTranslated: true, surfaces: ["desktop"], storedAfter: 99 });
  mock.session(on);
  await $.prompt.submit({ ...prompt, text: "请检查甲", turnId: "running-turn" });
  await $.prompt.submit({ ...prompt, text: "请检查乙", turnId: "running-turn" });
  await $.session.append({
    door: "delivery",
    origin: { kind: "composer" },
    uuid: "queued-a",
    message: folded("请检查甲"),
  });
  await $.session.append({
    door: "delivery",
    origin: { kind: "composer" },
    uuid: "queued-b",
    message: folded("请检查乙"),
  });
  const app = await appPrompt($, "sent-id", ENGLISH);
  expect(await app.find({ text: "请检查甲" })).toBeUndefined();
  expect(await app.find({ text: "请检查乙" })).toBeUndefined();
  expect(await (await userRow($, "queued-a", ENGLISH)).find({ text: "请检查甲" })).toBeDefined();
  expect(await (await userRow($, "queued-b", ENGLISH)).find({ text: "请检查乙" })).toBeDefined();
});

for (const [stored, surfaces] of [
  ["its own row", ["desktop"]],
  ["a folded row", ["terminal"]],
] as const) {
  test(`a prompt stored as ${stored}, with ${surfaces[0]} attached, asks the transcript for nothing`, async ($, on) => {
    const h = setup(on, {
      inputTranslated: true,
      surfaces: [...surfaces],
      surfaceIds: { "queued-row": { ids: ["sent-id"] } },
    });
    mock.session(on);
    await $.prompt.submit({ ...prompt, turnId: "running-turn" });
    await $.session.append(
      stored === "a folded row"
        ? { door: "delivery", origin: { kind: "composer" }, uuid: "queued-row", message: folded("请检查") }
        : {
            door: "prompt",
            origin: { kind: "composer" },
            uuid: "queued-row",
            message: { type: "user", role: "user", content: [{ type: "text", text: "请检查" }] },
          },
    );
    await h.clock.settle();
    expect(h.calls.filter((r) => r.operation === "link").map((r) => r.row)).toEqual(["queued-row"]);
    expect(h.calls.some((r) => r.operation === "ids")).toBe(false);
  });
}
