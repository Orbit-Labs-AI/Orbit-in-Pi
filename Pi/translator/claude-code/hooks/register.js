import {
  startOutputRunner,
  drawsLater,
  scheduleAnswer,
  resumePending,
  carries,
  noteStep,
  taskDrawing,
  rememberChild,
  knownChild,
  sendingTasks,
  translateTask,
  questionText,
} from "./answers.js";
import { COMMAND, displayLabel, TOOL } from "./features.js";
import { needsTranslation } from "./literals.js";
import {
  links,
  unmapped,
  mapRows,
  noteSurface,
  textOf,
  answerBlock,
  personText,
  promptAt,
  holdsPrompt,
  waitingFor,
  changeWaiting,
  submitting,
  toEnglish,
  placePrompt,
  loaded,
  adopt,
  lookups,
  lookUp,
} from "./rows.js";
import {
  recalls,
  recallFor,
  rememberRecall,
  drafts,
  inSessionQueue,
  modesFor,
  invoke,
  worker,
  beginTranslation,
  isLive,
  showRecord,
  command,
  SETTINGS_PANE,
  renderPane,
  renderHint,
  renderBand,
  ownFill,
  useWorker,
  isVisible,
} from "./session.js";
import { COMMAND_SPEC } from "./settings.js";
import {
  loopMember,
  loopKey,
  member,
  sessionModel,
  abortable,
  outputWarning,
  readAnswerRow,
  readPromptRow,
  writeReply,
  readWaiting,
} from "./state.js";

const PEOPLE = ["composer", "sdk", "bridge", "scheduled-trigger"];
const isPerson = (origin) => PEOPLE.includes(origin?.kind) || (origin?.kind === "plugin" && origin.asUser === true);
// Claude expands real commands itself; other slash-prefixed text can be a prompt.
async function isCommand($, e, text) {
  if (e.command) return true;
  const name = /^\/([^\s/]+)(?:\s|$)/u.exec(text)?.[1];
  if (!name) return false;
  try {
    return (await $.command.list()).some((command) => command.name === name);
  } catch {
    return true;
  }
}

export function register(on, options) {
  if (options?.bridgePath) useWorker(options.bridgePath);
  const stepRows = new Map(); // one active provider step per session/agent loop
  let historyRestored; // the history file's pass of this copy of the module

  on("session.start", async ($, e, next) => {
    // SKILL.md can reserve this name before registration. command.run handles either case.
    try {
      await $.command.register({ ...COMMAND_SPEC, immediate: true });
    } catch (error) {
      if (!/\brefused\b/.test(error?.message))
        $.ui.log(`${TOOL}: /translator was not registered: ${error?.message ?? error}`, { to: "debug" });
    }
    const sessionId = await $.session.id();
    startOutputRunner($);
    try {
      await adopt($, sessionId);
    } finally {
      void resumePending($, sessionId).catch(() => {});
    }
    historyRestored ??= invoke($, { operation: "history" }, undefined, 30000).catch(() => {});
    return next(e);
  });
  on("classic.SessionStart", { source: ["clear", "resume", "fork"] }, async ($, e, next) => {
    const started = await next(e);
    // In-process /resume and /branch run before the session ID switches.
    void (async () => {
      for (let tries = 0; tries < 100 && (await $.session.id()) !== e.session_id; tries++) await $.clock.sleep(20);
      if ((await $.session.id()) !== e.session_id) return;
      await adopt($, e.session_id, { fork: e.source === "fork", workspace: e.transcript_path?.split("/").at(-2) });
    })().catch(() => {});
    return started;
  });
  // Even a command failure must not send SKILL.md to the model.
  on("command.run", { command: COMMAND }, ($, e) => command($, e.args)).catch(($, e, next) => ({
    text: `${TOOL}: settings unavailable (${next.error.message || next.error.kind}).`,
  }));
  on("prompt.edit", async ($, e, next) => {
    const result = await next(e);
    recallFor(await $.session.id()).edited(result.text);
    return result;
  });
  on("prompt.fill", async ($, e, next) => {
    if (ownFill !== undefined && e.text === ownFill && e.mode === "replace") return next(e);
    const result = await next(e);
    if (result.isFilled)
      recallFor(await $.session.id()).edited(e.mode === "replace" ? e.text : (await $.prompt.read()).text);
    return result;
  });
  on("session.end", async ($, e, next) => {
    recalls.clear();
    drafts.clear();
    loaded.clear();
    lookups.clear();
    await Promise.allSettled(links);
    return next(e);
  });

  on("prompt.submit", async ($, e, next) => {
    if (!isPerson(e.origin) || e.isMeta) return next(e);
    const body = personText(e.text);
    if (await isCommand($, e, body)) return next(e);
    const sessionId = await $.session.id();
    const replay = e.origin.kind === "composer" ? recallFor(sessionId).takeReplay(body) : undefined;
    if (!needsTranslation(body)) return next(e);
    const task = beginTranslation($, sessionId, "input", next.signal);
    // An interrupt may leave a queued prompt for the engine to deliver later.
    let passed = false,
      waiting;
    const cancelled = () =>
      e.turnId && next.signal?.aborted && !passed
        ? next(e)
        : { drop: "Prompt NOT sent: translation was cancelled or the session changed." };
    try {
      const modes = await abortable(
        inSessionQueue(sessionId, () => modesFor($, sessionId)),
        task.stop.signal,
      );
      const model = await sessionModel($);
      if (!(await isLive($, task))) return cancelled();
      const result = await worker(
        $,
        {
          operation: "input",
          sessionId,
          text: body,
          model,
          modes,
          source: e.origin.kind,
          imageCount: e.attachments?.length || 0,
          ...(replay && { replay }),
        },
        task.stop.signal,
        task.show,
      );
      if (!(await isLive($, task)) || result.status === "cancelled") return cancelled();
      task.commit(); // No longer translating; native abort still guards submission below.
      if (result.data) await showRecord($, result.data, task);
      if (!(await isLive($, task))) return cancelled();
      if (result.status === "skipped") return next(e);
      if (result.status !== "translated" || typeof result.text !== "string" || !result.data) {
        return { drop: `Prompt NOT sent: ${result.error || "translation unavailable"}` };
      }
      // Pass typed text through history and replace only the row that reaches the model.
      const media = Boolean(e.turnId) && (e.attachments ?? []).some((item) => item.type !== "document");
      const at = e.text.indexOf(body);
      const down = media ? { ...e, text: e.text.slice(0, at) + result.text + e.text.slice(at + body.length) } : e;
      waiting = {
        text: result.text,
        original: body,
        ...(media && { stored: result.text }),
        translated: result.data.translated,
        requestId: result.data.requestId,
      };
      await changeWaiting($, sessionId, (entries) => [...entries, waiting]).catch(() => {});
      if (!e.turnId) submitting.set(sessionId, waiting);
      let entered;
      passed = true;
      try {
        entered = await next(down);
      } finally {
        if (submitting.get(sessionId) === waiting) submitting.delete(sessionId);
      }
      if (entered?.drop) {
        void changeWaiting($, sessionId, (entries) =>
          entries.filter((entry) => entry.requestId !== waiting.requestId),
        ).catch(() => {});
        return entered;
      }
      if (e.turnId && !media && typeof entered?.text === "string" && entered.text !== e.text) {
        // A downstream edit means the stored row may differ from the submitted text.
        const rewritten = personText(entered.text),
          at = rewritten.indexOf(body.trim());
        const english =
          at < 0 ? waiting.text : rewritten.slice(0, at) + waiting.text + rewritten.slice(at + body.trim().length);
        void changeWaiting($, sessionId, (entries) =>
          entries.map((entry) =>
            entry.requestId === waiting.requestId ? { ...entry, original: rewritten, text: english } : entry,
          ),
        ).catch(() => {});
      }
      await rememberRecall($, sessionId, result.data);
      return entered;
    } catch (error) {
      if (waiting)
        void changeWaiting($, sessionId, (entries) =>
          entries.filter((entry) => entry.requestId !== waiting.requestId),
        ).catch(() => {});
      if (task.stop.signal.aborted) return cancelled();
      throw error;
    } finally {
      task.finish();
    }
  }).catch((_$, _e, next) => {
    if (next.called) throw new Error("Downstream prompt submission failed");
    return { drop: "Prompt NOT sent: translation, local recording, or preview failed." };
  });

  // Settings hooks should see the English prompt too.
  on("classic.UserPromptSubmit", async ($, e, next) => {
    if (typeof e.prompt !== "string") return next(e);
    const sessionId = await $.session.id();
    const { content, taken } = toEnglish(
      [{ type: "text", text: e.prompt }],
      await waitingFor($, sessionId),
      submitting.get(sessionId),
    );
    return next(taken.length ? { ...e, prompt: textOf(content) } : e);
  }).catch(($, e, next) => next(e));

  // Unsupported delegation events must not disable normal prompt translation.
  try {
    on("agent.spawn", async ($, e, next) => {
      const sessionId = await $.session.id();
      // session.send can trigger a second spawn of the same task.
      if (
        [...sendingTasks].some(
          (send) => send.sessionId === sessionId && send.parentId === e.parentAgentId && send.text === e.prompt,
        )
      )
        return next(e);
      if (e.workflow && needsTranslation(e.prompt)) {
        const config = await invoke($, { operation: "config", modes: await modesFor($, await $.session.id()) });
        if (config.config?.enabled !== false)
          return { deny: "Task NOT sent: this host cannot rewrite workflow agent prompts." };
        return next(e);
      }
      const prompt = await translateTask(
        $,
        e.prompt,
        e.model ?? e.parentModel,
        "agent.spawn",
        e.tool_use_id ? { kind: "tool", id: e.tool_use_id } : undefined,
        next.signal,
      );
      const spawned = await next(prompt === e.prompt ? e : { ...e, prompt });
      if (spawned.agentId) {
        try {
          await rememberChild($, sessionId, spawned.agentId, e.parentAgentId);
        } catch {
          await outputWarning(
            $,
            "Child identity could not be recorded; later follow-up translation may be unavailable.",
          );
        }
      }
      return spawned;
    }).catch(($, e, next) => {
      if (next.called) throw new Error("Downstream task launch failed");
      return { deny: "Task NOT sent: translation, recording, or preview failed." };
    });
  } catch {
    /* The host does not offer agent.spawn; ordinary translation remains available. */
  }
  try {
    on("session.send", async ($, e, next) => {
      if (!needsTranslation(e.text) && !needsTranslation(e.text, { output: true, task: true })) return next(e);
      // Only parent-to-child instructions qualify; reports and peers stay intact.
      const agents = await $.agent.list();
      const targets = agents.filter((agent) => [agent.id, agent.name, agent.teammateId].includes(e.to));
      const sessionId = await $.session.id();
      const remembered = !targets.length && (await knownChild($, sessionId, e.to));
      const target =
        targets.length === 1 ? targets[0] : remembered && { id: e.to, parentId: remembered.parentId || undefined };
      if (!target || target.parentId !== e.agentId) return next(e);
      const text = await translateTask(
        $,
        e.text,
        undefined,
        "session.send",
        { kind: "agent", id: target.id },
        next.signal,
      );
      const sending = { sessionId, parentId: e.agentId, text };
      sendingTasks.add(sending);
      try {
        return await next(text === e.text ? e : { ...e, text });
      } finally {
        sendingTasks.delete(sending);
      }
    }).catch(($, e, next) => {
      if (next.called) throw new Error("Downstream task delivery failed");
      return { isDelivered: false, reason: "Task NOT sent: translation, recording, or preview failed." };
    });
  } catch {
    /* No session.send on this host: no unsafe tool-result rewrite fallback. */
  }
  on("tool.call", { tool: "AskUserQuestion" }, async ($, e, next) => {
    try {
      const text = questionText(e.questions),
        sessionId = await $.session.id();
      if (text.trim() && e.tool_use_id) {
        await scheduleAnswer($, {
          sessionId,
          turnId: `question:${e.tool_use_id}`,
          step: "question",
          answer: text,
          rows: [],
          agentId: e.agentId,
          display: { kind: "tool", id: e.tool_use_id },
        });
      }
    } catch {
      /* An optional drawing never blocks the question or changes its answer. */
    }
    return next(e);
  }).catch(($, e, next) => {
    if (next.called) throw new Error("Downstream question failed");
    return next(e);
  });

  on("turn.start", async ($, e, next) => {
    const started = await next(e);
    if (e.agentId) return started;
    try {
      const sessionId = await $.session.id();
      await writeReply($, member(sessionId), { uuid: "", text: "" });
      void mapRows($, sessionId, { tries: 2 }).catch(() => {});
    } catch {
      /* Bookkeeping only. */
    }
    return started;
  }).catch(($, e, next) => next(e));
  // Relay provider chunks unchanged; only a finished step can be translated.
  on("turn.step", async function* ($, e, next) {
    const sessionId = await $.session.id();
    const key = loopKey(sessionId, e.agentId),
      rows = { sessionId, turnId: e.turnId, rows: [] };
    stepRows.set(key, rows);
    try {
      const result = yield* next(e);
      try {
        // The question can be waiting for a choice before the turn ends.
        const questions = result.toolUses?.filter((tool) => tool.name === "AskUserQuestion") ?? [];
        for (const tool of questions) {
          const answer = questionText(tool.input?.questions);
          if (tool.id && answer.trim())
            await scheduleAnswer($, {
              sessionId,
              turnId: `question:${tool.id}`,
              step: "question",
              answer,
              rows: [],
              agentId: e.agentId,
              display: { kind: "tool", id: tool.id },
            });
        }
        if (!e.agentId) await noteStep($, e, result, sessionId, rows.rows, next.signal);
        if (questions.length) $.clock.after(0, () => resumePending($, sessionId).catch(() => {}));
      } catch {
        await outputWarning($, "Output translation/recording unavailable; original answer retained.");
      }
      return result;
    } finally {
      if (stepRows.get(key) === rows) stepRows.delete(key);
      if (!e.agentId) {
        await Promise.allSettled(links);
        void mapRows($, sessionId).catch(() => {});
      }
    }
  });
  on("session.append", { door: "response" }, async ($, e, next) => {
    const stored = await next(e);
    try {
      const text = textOf(stored.message.content);
      if (stored.uuid && text.trim()) {
        const sessionId = await $.session.id(),
          rows = stepRows.get(loopKey(sessionId, e.agentId));
        const block = answerBlock(stored.message.content);
        if (rows) rows.rows.push({ uuid: stored.uuid, text, block });
        await writeReply($, loopMember(sessionId, e.agentId), {
          uuid: stored.uuid,
          text,
          block,
          ...(rows && { turnId: rows.turnId }),
        });
      }
    } catch {
      /* Bookkeeping only; without an id the native notice remains. */
    }
    return stored;
  }).catch(($, e, next) => next(e));
  on("session.append", { door: "prompt" }, placePrompt).catch(($, e, next) => next(e));
  on("session.append", { message: { name: "queued_command" } }, placePrompt).catch(($, e, next) => next(e));
  on("turn.complete", async ($, e, next) => {
    let sessionId;
    try {
      sessionId = await $.session.id();
      const key = loopKey(sessionId, e.agentId);
      // Use the final child report, not an intermediate provider step.
      const carry = carries.get(key)?.turnId === e.turnId ? carries.get(key) : undefined;
      carries.delete(key);
      if (e.agentId) {
        if (e.reason === "answer" && !e.isAborted && e.answer)
          await scheduleAnswer(
            $,
            {
              sessionId,
              agentId: e.agentId,
              turnId: e.turnId,
              answer: e.answer,
              rows: [],
              model: e.usage?.model,
              display: { kind: "agent", id: e.agentId },
            },
            next.signal,
          );
      } else if (carry && ["answer", "error"].includes(e.reason)) {
        await scheduleAnswer(
          $,
          { sessionId, turnId: e.turnId, step: "cut", answer: carry.answer, rows: carry.rows, model: e.usage?.model },
          next.signal,
        );
      } else if (e.reason === "answer" && !e.isAborted && e.answer) {
        await scheduleAnswer(
          $,
          { sessionId, turnId: e.turnId, answer: e.answer, rows: [], model: e.usage?.model },
          next.signal,
        );
      }
    } catch {
      await outputWarning($, "Output translation/recording unavailable; original answer retained.");
    } finally {
      if (sessionId)
        await resumePending($, sessionId, !e.isAborted && e.reason !== "aborted" && !(await drawsLater($))).catch(
          () => {},
        );
    }
    return next(e);
  });

  on("ui.render", { component: ["ToolUse", "ToolResult", "AskUserQuestion"] }, async ($, e, next) => {
    const drawn = await next(e);
    try {
      await noteSurface($, e);
      // A plugin-created question can lack a tool result.
      if (e.component === "AskUserQuestion") void resumePending($, await $.session.id()).catch(() => {});
      return await taskDrawing($, e, drawn);
    } catch {
      return drawn;
    }
  });
  on("ui.render", { component: "AssistantMessage" }, async ($, e, next) => {
    const drawn = await next(e);
    await noteSurface($, e);
    if (e.props.isSummary || typeof e.props.text !== "string" || !e.props.text.trim() || !e.requestId) return drawn;
    const { value } = await readAnswerRow($, `row:${e.requestId}`);
    if (typeof value?.translated !== "string") {
      void lookUp($, e.requestId).catch(() => {});
      return drawn;
    }
    // An ID from a remote surface can represent only one block of the message.
    if (typeof value.text === "string" && value.text.trim() !== e.props.text.trim()) return drawn;
    const { Box, Text, Markdown } = $.ui.resolve(e);
    return Box({
      flexDirection: "column",
      children: [
        drawn,
        Box({
          flexDirection: "column",
          marginTop: 1,
          paddingLeft: 2,
          children: [Text({ dimColor: true, children: displayLabel("output") }), Markdown({ text: value.translated })],
        }),
      ],
    });
  });

  on("ui.render", { component: "UserMessage" }, async ($, e, next) => {
    if (e.props.origin?.kind === "task-notification") {
      const drawn = await next(e);
      try {
        await noteSurface($, e);
        return await taskDrawing($, e, drawn);
      } catch {
        return drawn;
      }
    }
    if (!e.requestId) return next(e);
    await noteSurface($, e);
    let { value } = await readPromptRow($, `row:${e.requestId}`);
    if (typeof value?.original !== "string" && isPerson(e.props.origin) && typeof e.props.text === "string") {
      // The journal link can arrive after the first draw.
      const sessionId = await $.session.id();
      const { value: waiting } = await readWaiting($, member(sessionId));
      const shown = e.props.text.trim();
      const folded = e.surface === "terminal" ? [] : (unmapped.get(sessionId) || []).filter((entry) => entry.folded);
      const matches = [...(Array.isArray(waiting) ? waiting : []), ...folded].filter(
        (entry) =>
          typeof entry?.original === "string" &&
          [entry.submitted ?? entry.text, entry.original].some((text) => text?.trim() === shown),
      );
      value = matches.every((entry) => entry.original === matches[0].original) ? matches.at(-1) : undefined;
    }
    if (typeof value?.original !== "string") {
      if (isPerson(e.props.origin)) void lookUp($, e.requestId).catch(() => {});
      return next(e);
    }
    const sent = value.submitted ?? value.text ?? value.translated;
    const at =
      typeof e.props.text === "string" && typeof sent === "string" && !holdsPrompt(e.props.text, sent)
        ? promptAt(e.props.text, value.original)
        : -1;
    const drawn = await next(
      at < 0
        ? e
        : {
            ...e,
            props: {
              ...e.props,
              text: e.props.text.slice(0, at) + sent + e.props.text.slice(at + value.original.trim().length),
            },
          },
    );
    const { Box, Text } = $.ui.resolve(e);
    return Box({
      flexDirection: "column",
      children: [
        drawn,
        Box({
          flexDirection: "column",
          paddingLeft: 2,
          children: [Text({ dimColor: true, children: displayLabel("input") }), Text({ children: value.original })],
        }),
      ],
    });
  });
  on("ui.render", { component: "Pane", requestId: SETTINGS_PANE }, renderPane);
  on("ui.render", { component: "PromptHint" }, async ($, e, next) => {
    const sessionId = await $.session.id();
    if (!isVisible(sessionId)) {
      void adopt($, sessionId).catch(() => {});
      return next(e);
    }
    return renderHint($, e, next, sessionId);
  });
  on("ui.render", { component: "AbovePrompt" }, renderBand);
}
