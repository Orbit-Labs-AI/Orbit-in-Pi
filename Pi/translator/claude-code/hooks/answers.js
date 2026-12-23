import { displayLabel, TOOL } from "./features.js";
import { needsTranslation } from "./literals.js";
import { linkRow, addUnmapped, mapRows, textOf, holdsPrompt, taskId, placeTask } from "./rows.js";
import { inSessionQueue, modesFor, workerFile, worker, beginTranslation, isLive, showRecord } from "./session.js";
import {
  setAnswer,
  loopMember,
  loopKey,
  member,
  serialized,
  sessionModel,
  abortable,
  outputWarning,
  readReply,
  readTasks,
  readMemory,
  writeMemory,
} from "./state.js";

const PENDING = { plugin: "translator", key: "pending" };
const HANDLED = { plugin: "translator", key: "handled" };

const pendingUpdates = new Map();
const completedOutputs = new Map();
const COPY = Math.random().toString(36).slice(2);
// Claim by turn and step across reloads: a Stop hook can produce another identical answer.
async function claimAnswer($, sessionId, turnId, step, agentId) {
  const key = `${loopKey(sessionId, agentId)}:${turnId}`,
    steps = completedOutputs.get(key);
  if (step === undefined ? steps : steps?.includes(step)) return false;
  completedOutputs.set(key, [...(steps || []), step]);
  if (completedOutputs.size > 64) completedOutputs.delete(completedOutputs.keys().next().value);
  try {
    const ref = { ...HANDLED, id: `${loopMember(sessionId, agentId)}:turn:${turnId}` };
    for (let attempt = 0; attempt < 16; attempt++) {
      const { value, version } = await $.state.get(ref);
      const taken = value?.turnId === turnId ? (Array.isArray(value.steps) ? value.steps : []) : [];
      if (value?.turnId === turnId && (step === undefined || taken.includes(step))) return false;
      const written = await $.state.set(ref, { turnId, steps: [...taken, step] }, { ifVersion: version });
      if (written.isSet) break;
    }
  } catch {
    /* This copy's own record still applies. */
  }
  return true;
}
// Queue output per session; a headless run must flush its notice before exiting.
const outputQueues = new Map();
// A timer created inside turn.step inherits its abort. Start the runner at session.start.
let outputRunner, wakeOutput;
const queuedOutputs = [];
export function startOutputRunner($) {
  if (outputRunner) return;
  $.clock.after(0, async () => {
    if (outputRunner) return;
    outputRunner = true;
    while (true) {
      if (!queuedOutputs.length)
        await new Promise((resolve) => {
          wakeOutput = resolve;
        });
      wakeOutput = undefined;
      for (const { job, resolve, reject } of queuedOutputs.splice(0)) runAnswer($, job).then(resolve, reject);
    }
  });
}
function queueOutput(job) {
  return new Promise((resolve, reject) => {
    queuedOutputs.push({ job, resolve, reject });
    wakeOutput?.();
  });
}
export async function drawsLater($) {
  try {
    return (await $.session.surfaces()).length > 0;
  } catch {
    return false;
  }
}
async function replyRow($, job) {
  if (job.rows.length) return job.rows.at(-1);
  const { value } = await readReply($, loopMember(job.sessionId, job.agentId));
  return value?.uuid &&
    (!job.agentId || value.turnId === job.turnId) &&
    value.text.trim() &&
    job.answer.trimEnd().endsWith(value.text.trim())
    ? value
    : undefined;
}
export async function scheduleAnswer($, job, signal) {
  if (!(await claimAnswer($, job.sessionId, job.turnId, job.step, job.agentId))) return;
  // Claim skipped steps too, so turn.complete cannot retranslate a fragment.
  if (!needsTranslation(job.answer, { output: true })) return;
  const reply = job.display?.kind === "tool" || job.row ? undefined : await replyRow($, job);
  const { rows: _rows, ...work } = {
    ...job,
    ...(job.display?.kind === "tool"
      ? { row: undefined }
      : reply && { row: reply.uuid, ...(Number.isSafeInteger(reply.block) && { block: reply.block }) }),
  };
  const wait = !(await drawsLater($)) && !job.selection && job.display?.kind !== "tool";
  if (wait && !outputRunner) return translateAnswer($, work, signal);
  await changePending($, job.sessionId, (jobs) => [...jobs, { ...work, owner: wait ? COPY : "" }]);
  if (wait) {
    try {
      await abortable(queueOutput(work), signal);
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
    return;
  }
  // Selection dialogs can wait indefinitely for input.
  if (job.selection)
    $.clock.after(0, () =>
      resumePending($, job.sessionId).catch(() =>
        outputWarning($, "Output translation unavailable; original selection retained."),
      ),
    );
}
const leaseKey = (job) => `${job.agentId ? `agent:${job.agentId}:` : ""}${job.turnId}:${job.step ?? ""}`;
async function leaseAnswer($, job) {
  const stream = $.process.spawn({
    argv: ["node", await workerFile($)],
    input: JSON.stringify({ operation: "lease", sessionId: job.sessionId, lease: leaseKey(job) }),
  });
  stream.result.catch(() => {});
  const release = () => {
    void stream.return().catch(() => {});
  };
  try {
    let out = "";
    for (let chunk; !out.includes("\n") && !(chunk = await stream.next()).done;)
      if (chunk.value.stream === "stdout") out += chunk.value.text;
    return { done: JSON.parse(out.split("\n")[0] || "{}").status === "done", release };
  } catch {
    release();
    return { done: false, release };
  }
}
// The previous copy may still be translating this answer after a reload.
function runAnswer($, job) {
  return serialized(outputQueues, job.sessionId, async () => {
    const lease = await leaseAnswer($, job);
    try {
      if (!lease.done) await translateAnswer($, { ...job, lease: leaseKey(job) });
    } finally {
      lease.release();
    }
  })
    .catch(() => outputWarning($, "Output translation/recording unavailable; original answer retained."))
    .finally(() =>
      changePending($, job.sessionId, (jobs) => jobs.filter((entry) => leaseKey(entry) !== leaseKey(job))).catch(
        () => {},
      ),
    );
}
function changePending($, sessionId, change) {
  return serialized(pendingUpdates, sessionId, async () => {
    // Compare state versions so concurrent steps cannot discard each other’s jobs.
    for (let attempt = 0; attempt < 16; attempt++) {
      const { value, version } = await $.state.get({ ...PENDING, id: member(sessionId) });
      const jobs = change(Array.isArray(value) ? value : []).slice(-128);
      const written = await $.state.set({ ...PENDING, id: member(sessionId) }, jobs, { ifVersion: version });
      if (written.isSet) return;
    }
    throw new Error("Pending translations changed too often");
  });
}
export async function resumePending($, sessionId, wait = false) {
  let jobs = [];
  await changePending($, sessionId, (list) => {
    jobs = list.filter((job) => job.owner !== COPY);
    return list.map((job) => ({ ...job, owner: COPY }));
  });
  const running = jobs.map((job) => runAnswer($, job));
  if (wait) await Promise.all([...running, outputQueues.get(sessionId)]);
}
async function translateAnswer($, { sessionId, turnId, answer, row, block, model, lease, agentId, display }, signal) {
  if (signal?.aborted) return;
  const here = async () => (await $.session.id()) === sessionId;
  const task = beginTranslation($, sessionId, "output", signal);
  try {
    const modes = await abortable(
      inSessionQueue(sessionId, () => modesFor($, sessionId)),
      task.stop.signal,
    );
    if (!(await isLive($, task))) return;
    const result = await worker(
      $,
      {
        operation: "output",
        sessionId,
        turnId,
        text: answer,
        model: model || (await sessionModel($)),
        modes,
        ...(row && { row }),
        ...(lease && { lease }),
        ...(agentId && { agentId }),
        ...(display && { display }),
      },
      task.stop.signal,
      task.show,
    );
    if (!(await isLive($, task)) || result.status === "cancelled") return;
    // Once published, a completed result cannot be cancelled.
    task.commit();
    if (result.status === "translated" && typeof result.data?.translated === "string" && display) {
      await placeTask($, sessionId, { ...result.data, display, original: answer, turnId });
    }
    if (result.status === "translated" && typeof result.data?.translated === "string" && row) {
      try {
        await setAnswer($, row, { translated: result.data.translated }, block);
        if (!result.linked) linkRow($, sessionId, result.data.requestId, row); // A worker of an older copy.
        addUnmapped(sessionId, [{ row, direction: "output", translated: result.data.translated }]);
        void mapRows($, sessionId, { tries: 8 }).catch(() => {});
      } catch {
        if (await here())
          await outputWarning($, "Chinese answer could not be drawn; it remains in the ctrl+o transcript.");
      }
    }
    if (result.data) await showRecord($, result.data, task);
    if (result.status === "failed" && (await here()))
      await outputWarning(
        $,
        `Output translation unavailable (${result.error || "unknown error"}); original answer retained.`,
      );
  } catch (error) {
    if (!task.stop.signal.aborted) throw error;
  } finally {
    task.finish();
  }
}
const CUT = ["max_tokens", "model_context_window_exceeded"];
export const carries = new Map(); // loop -> { turnId, answer, rows }
const SELECTION_TOOLS = ["AskUserQuestion", "ExitPlanMode"];
export async function noteStep($, e, result, sessionId, rows, signal) {
  const key = loopKey(sessionId, e.agentId);
  const carry = carries.get(key)?.turnId === e.turnId ? carries.get(key) : undefined;
  carries.delete(key);
  const selection = result.toolUses?.length > 0 && result.toolUses.every((tool) => SELECTION_TOOLS.includes(tool.name));
  if (
    (result.toolUses?.length && !selection) ||
    !result.answer?.trim() ||
    result.stopReason === "refusal" ||
    !result.stopReason
  )
    return;
  const answer = carry ? `${carry.answer}\n${result.answer}` : result.answer,
    all = [...(carry?.rows || []), ...rows];
  if (CUT.includes(result.stopReason)) return void carries.set(key, { turnId: e.turnId, answer, rows: all });
  await scheduleAnswer(
    $,
    {
      sessionId,
      turnId: e.turnId,
      step: e.index,
      answer,
      rows: all,
      model: e.model,
      ...(selection && { selection: true }),
    },
    signal,
  );
}
export async function taskDrawing($, e, drawn) {
  let display,
    direction = "output",
    original;
  if (e.component === "AskUserQuestion") display = { kind: "tool", id: e.requestId };
  else if (e.component === "ToolUse") {
    display = { kind: "tool", id: e.props.tool_use_id ?? e.requestId };
    direction = "input";
  } else if (
    e.component === "ToolResult" &&
    ["Agent", "Task"].includes(e.props.tool) &&
    !e.props.isErrored &&
    !e.props.isInterrupted
  ) {
    const output = e.props.output;
    if (typeof output?.agentId === "string" && output.status === "completed") {
      display = { kind: "agent", id: output.agentId };
      original = textOf(output.content).trim();
    }
  } else if (
    e.component === "UserMessage" &&
    e.props.origin?.kind === "task-notification" &&
    e.props.task?.status === "completed"
  ) {
    display = { kind: "agent", id: e.props.task.id };
    original = e.props.text?.trim();
  }
  if (!display?.id) return drawn;
  const id = `${member(await $.session.id())}:${taskId(display, direction)}`;
  const { value } = await readTasks($, id);
  const entry = (Array.isArray(value) ? value : []).findLast(
    (item) => original === undefined || holdsPrompt(original, item.original),
  );
  const followUp =
    display.kind === "agent" && direction === "output"
      ? (await readTasks($, `${member(await $.session.id())}:${taskId(display, "input")}`)).value?.at(-1)
      : undefined;
  if (!entry && !followUp) return drawn;
  const { Box, Text, Markdown } = $.ui.resolve(e);
  const additions = [];
  if (followUp)
    additions.push(
      Box({
        flexDirection: "column",
        children: [
          Text({ dimColor: true, children: `${TOOL} · Input · Latest child task · display only` }),
          Markdown({ text: followUp.inputDisplay ? followUp.translated : followUp.original }),
        ],
      }),
    );
  if (entry) {
    const text = direction === "input" && !entry.inputDisplay ? entry.original : entry.translated;
    additions.push(
      Box({
        flexDirection: "column",
        children: [
          Text({
            dimColor: true,
            children: direction === "input" ? `${TOOL} · Input · Chinese task · display only` : displayLabel(direction),
          }),
          // Older desktop engines reject unbounded Markdown around a question dialog.
          e.component === "AskUserQuestion" ? Text({ children: text }) : Markdown({ text }),
        ],
      }),
    );
  }
  const addition = Box({ flexDirection: "column", children: additions });
  // Preserve the question’s own controls.
  return Box({
    flexDirection: "column",
    children: e.component === "AskUserQuestion" ? [addition, drawn] : [drawn, addition],
  });
}
// A completed foreground child can disappear from agent.list.
const childRef = (sessionId, id) => `${member(sessionId)}:child:${id}`;
export async function rememberChild($, sessionId, id, parentId) {
  const value = { parentId: parentId ?? "" },
    key = childRef(sessionId, id);
  await writeMemory($, key, value);
  if ((await $.env.get("TRANSLATOR_NO_PERSIST")) !== "1") await $.store.set(key, value);
}
export async function knownChild($, sessionId, id) {
  const key = childRef(sessionId, id),
    { value } = await readMemory($, key);
  return value ?? ((await $.env.get("TRANSLATOR_NO_PERSIST")) !== "1" ? await $.store.get(key) : undefined);
}
export const sendingTasks = new Set(); // resumes inside session.send must not translate twice
export async function translateTask($, text, model, source, display, signal) {
  const input = needsTranslation(text),
    reverse = needsTranslation(text, { output: true, task: true });
  if (!input && !reverse) return text;
  const sessionId = await $.session.id(),
    task = beginTranslation($, sessionId, "input", signal);
  try {
    const modes = await abortable(
      inSessionQueue(sessionId, () => modesFor($, sessionId)),
      task.stop.signal,
    );
    const request = {
      sessionId,
      text,
      model: model || (await sessionModel($)),
      modes,
      source,
      ...(display && { display }),
    };
    let submitted = text,
      data;
    if (input) {
      const result = await worker($, { ...request, operation: "input" }, task.stop.signal, task.show);
      if (!(await isLive($, task)) || result.status === "cancelled") throw new Error("translation cancelled");
      if (result.status === "skipped") return text; // Explicit Input off.
      if (result.status !== "translated" || typeof result.text !== "string" || !result.data)
        throw new Error(result.error || "translation unavailable");
      submitted = result.text;
      data = result.data;
    }
    if (reverse) {
      try {
        const preview = await worker(
          $,
          { ...request, operation: "task-display", submitted },
          task.stop.signal,
          task.show,
        );
        if (preview.status === "cancelled") task.stop.abort();
        if (!(await isLive($, task))) throw new Error("translation cancelled");
        if (preview.status === "translated" && preview.data) data = preview.data;
        else if (preview.status !== "skipped") throw new Error(preview.error || "translation unavailable");
      } catch (error) {
        if (!(await isLive($, task))) throw error;
        // An unavailable preview must not block an English task.
        await outputWarning($, "Chinese task preview unavailable; English task retained.");
      }
    }
    if (!(await isLive($, task))) throw new Error("translation cancelled");
    task.commit();
    if (data) {
      if (display) await placeTask($, sessionId, { ...data, display, direction: "input", original: text, submitted });
      await showRecord($, data, task);
    }
    if (!(await isLive($, task))) throw new Error("translation cancelled");
    return submitted; // NEVER the reverse translation, even when it is cached/drawn.
  } finally {
    task.finish();
  }
}
export function questionText(questions) {
  return (Array.isArray(questions) ? questions : [])
    .map((question) =>
      [
        question.question,
        ...(Array.isArray(question.options) ? question.options : []).map((option) =>
          [option.label, option.description].filter((s) => typeof s === "string").join(": "),
        ),
      ]
        .filter((s) => typeof s === "string")
        .join("\n"),
    )
    .join("\n\n");
}
