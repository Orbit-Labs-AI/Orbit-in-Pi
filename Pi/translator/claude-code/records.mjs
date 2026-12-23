import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { submittedPrompt } from "../shared/core.mjs";
import {
  appendRecord,
  CACHE_WINDOW,
  createHistory,
  historyPath,
  optionalHistory,
  readRecords,
} from "../shared/history.mjs";

export function checkSession(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error("Invalid session ID");
}
export const memoryOnly = () => process.env.TRANSLATOR_NO_PERSIST === "1";
// The session's journal; never a path received from the mod or a continuation.
function journalPath(sessionId) {
  checkSession(sessionId);
  return join(dirname(dirname(historyPath())), "claude-sessions", `${sessionId}.jsonl`);
}
export const ROW = /^[A-Za-z0-9_-]{1,128}$/u;
const linkRecord = (sessionId, requestId, row) => ({
  schemaVersion: 2,
  host: "claude-code",
  sessionId,
  requestId,
  linkedRow: row,
  linkedAt: new Date().toISOString(),
});
export function storage(config, persistent, trace) {
  trace.traceFile = persistent ? journalPath(trace.sessionId) : undefined;
  const history = config.cacheEnabled
    ? optionalHistory(createHistory(persistent ? historyPath() : undefined))
    : undefined;
  const record = (data) => {
    if (trace.traceFile) appendRecord(trace.traceFile, { ...trace, ...data });
  };
  return { history, record };
}
export function saveResult(result, config, trace, { history, record }, row) {
  if (result.status === "skipped") return result;
  const output = trace.direction === "output";
  const data = {
    ...trace,
    status: result.status,
    completedAt: new Date().toISOString(),
    ...(result.status === "translated"
      ? {
          translated: result.text,
          ...(!output && { submitted: submittedPrompt(result.text, config) }),
          reused: result.reused === true,
          cachedFrom: result.cachedFrom,
          usage: result.usage,
          ...(result.reused && { model: result.model, thinkingLevel: result.thinkingLevel }),
          languageInstruction: !output && config.appendLanguageInstruction,
        }
      : { error: result.error }),
  };
  record(data);
  if (trace.lease && result.status === "translated") markDone(trace);
  const linked = row && ROW.test(row) && result.status === "translated";
  if (linked && trace.traceFile) appendRecord(trace.traceFile, linkRecord(trace.sessionId, trace.requestId, row));
  if (!output && result.status === "translated") history?.put(data);
  return {
    ...result,
    ...(!output && result.status === "translated" && { text: data.submitted }),
    data,
    ...(linked && { linked: true }),
  };
}

export function link(input) {
  const path = journalPath(input.sessionId);
  if (
    typeof input.requestId !== "string" ||
    !/^[a-f0-9-]{36}$/u.test(input.requestId) ||
    typeof input.row !== "string" ||
    !ROW.test(input.row)
  )
    throw new Error("Invalid display link");
  if (memoryOnly()) return { status: "linked", persisted: false };
  appendRecord(path, linkRecord(input.sessionId, input.requestId, input.row));
  return { status: "linked", persisted: true };
}

// When multiple records link to a row, the last one wins.
function journalRows(sessionId, window = Infinity) {
  const records = readRecords(journalPath(sessionId), window);
  const done = new Map(
    records.filter((r) => r.status === "translated" && typeof r.translated === "string").map((r) => [r.requestId, r]),
  );
  const rows = new Map();
  for (const { linkedRow, requestId } of records) {
    const data = typeof linkedRow === "string" && done.get(requestId);
    if (!data) continue;
    rows.delete(linkedRow);
    rows.set(
      linkedRow,
      data.direction === "output"
        ? { row: linkedRow, direction: "output", translated: data.translated }
        : {
            row: linkedRow,
            direction: "input",
            original: data.original,
            translated: data.translated,
            requestId,
            ...(typeof data.submitted === "string" &&
              data.submitted !== data.translated && { submitted: data.submitted }),
            ...(typeof data.model === "string" && { model: data.model }),
            ...(typeof data.thinkingLevel === "string" && { thinkingLevel: data.thinkingLevel }),
          },
    );
  }
  // Tool and child IDs identify displays independently of transcript rows.
  for (const data of done.values())
    if (validDisplay(data.display)) {
      const { display, direction, original, translated, turnId, inputDisplay, submitted } = data;
      rows.set(`${display.kind}:${display.id}:${inputDisplay ? "input" : direction}:${turnId ?? ""}`, {
        display,
        direction,
        original,
        translated,
        turnId,
        ...(inputDisplay && { inputDisplay, submitted }),
      });
    }
  return [...rows.values()];
}

export function validDisplay(value) {
  return value && ["tool", "agent"].includes(value.kind) && typeof value.id === "string" && ROW.test(value.id);
}

// Resolve transcripts from session IDs, never from an incoming path.
const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
function slice(path, from, length) {
  let fd;
  try {
    fd = openSync(path, "r");
    const start = from < 0 ? Math.max(0, fstatSync(fd).size + from) : from,
      bytes = Buffer.alloc(length);
    return bytes.toString("utf8", 0, readSync(fd, bytes, 0, length, start));
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
// A moved workspace can leave several copies; use the newest.
function transcriptPath(sessionId) {
  checkSession(sessionId);
  let workspaces, newest;
  try {
    workspaces = readdirSync(projectsDir());
  } catch {
    return undefined;
  }
  for (const workspace of workspaces) {
    const path = join(projectsDir(), workspace, `${sessionId}.jsonl`);
    try {
      const { mtimeMs } = statSync(path);
      if (!newest || mtimeMs > newest.mtimeMs) newest = { path, mtimeMs };
    } catch {
      /* Not in this workspace. */
    }
  }
  return newest?.path;
}
function recentSessions(sessionId, workspace) {
  if (typeof workspace !== "string" || !/^[^/\\]+$/u.test(workspace) || /^\.\.?$/u.test(workspace)) return [];
  const dir = join(projectsDir(), workspace);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => /^[a-zA-Z0-9_-]{1,80}\.jsonl$/u.test(name) && name !== `${sessionId}.jsonl`)
    .flatMap((name) => {
      try {
        return [{ id: basename(name, ".jsonl"), mtimeMs: statSync(join(dir, name)).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map(({ id }) => id);
}
// A branch names its parent; a desktop fork can instead copy its parent’s transcript.
function parentOf(sessionId, candidates) {
  const own = transcriptPath(sessionId);
  let copied,
    bytes = 0;
  try {
    for (const line of own ? transcriptLines(own) : []) {
      if ((bytes += line.length) > 64 * 1024 * 1024) break;
      const forked = /"forkedFrom":\{[^}]*"sessionId":"([a-zA-Z0-9_-]{1,80})"/u.exec(line)?.[1];
      const id =
        line.includes('"uuid":"') &&
        /"sessionId":"([a-zA-Z0-9_-]{1,80})"/u.exec(line.replace(/"forkedFrom":\{[^}]*\}/u, ""))?.[1];
      if (!id) continue;
      if (id !== sessionId) copied = id;
      else if (forked ?? copied) return forked ?? copied;
      else break;
    }
  } catch {
    /* An unreadable transcript names nothing. */
  }
  if (copied) return copied;
  for (const id of candidates.slice(0, 8)) {
    const path = transcriptPath(id);
    if (path && slice(path, -65536, 65536).includes(`"continuedInSessionId":"${sessionId}"`)) return id;
  }
}
// Only matching row IDs can link an unnamed fork. Block IDs retain the first 24 UUID characters.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
function holderOf(seen, candidates) {
  const rows = Array.isArray(seen)
    ? seen
        .filter((row) => typeof row === "string" && ROW.test(row))
        .slice(-100)
        .map((row) => (UUID.test(row) ? row.slice(0, 24) : `${row}"`))
    : [];
  let bytes = 0;
  for (const id of rows.length ? candidates.slice(0, 50) : []) {
    let text;
    try {
      if ((bytes += statSync(journalPath(id)).size) > 64 * 1024 * 1024) return undefined;
      text = readFileSync(journalPath(id), "utf8");
    } catch {
      continue;
    }
    if (rows.some((row) => text.includes(`"linkedRow":"${row}`))) return id;
  }
}
function lineage(input, candidates) {
  const chain = [];
  let id = parentOf(input.sessionId, candidates) ?? (memoryOnly() ? undefined : holderOf(input.seen, candidates));
  while (id && id !== input.sessionId && !chain.includes(id) && chain.length < 8) {
    chain.push(id);
    id = parentOf(id, []);
  }
  return chain;
}
// Delegated tasks are not evidence of what a person typed.
const humanInput = (record) =>
  !record.display &&
  !record.agentId &&
  !record.subagent &&
  !["agent.spawn", "session.send", "subagent"].includes(record.source);

function recentInputs() {
  const kept = [];
  let bytes = 0;
  for (const record of readRecords(historyPath(), CACHE_WINDOW).toReversed()) {
    if (
      !humanInput(record) ||
      record.status !== "translated" ||
      typeof record.original !== "string" ||
      typeof record.translated !== "string" ||
      !record.translated.trim()
    )
      continue;
    const { original, translated, submitted } = record;
    const entry = { original, translated, ...(typeof submitted === "string" && { submitted }) };
    if (kept.length === 500 || (bytes += Buffer.byteLength(JSON.stringify(entry)) + 1) > 512 * 1024) break;
    kept.push(entry);
  }
  return kept.reverse();
}
// Bound worker responses to fit the host’s process output buffer.
const ROWS_BYTES = 3 * 1024 * 1024;
export function displayRows(input) {
  checkSession(input.sessionId);
  const candidates = input.fork === true ? recentSessions(input.sessionId, input.workspace) : [];
  const chain = lineage(input, candidates),
    parent = chain[0];
  // Memory-only mode keeps no journals; a parent the transcript names still lends its settings.
  if (memoryOnly()) return { status: "rows", rows: [], ...(parent && { parent }) };
  // The nearest ancestor wins. Its journal is optional, unlike the active one.
  const lent = (id) => {
    try {
      return journalRows(id, CACHE_WINDOW);
    } catch {
      return [];
    }
  };
  const rows = new Map();
  for (const row of [...chain.toReversed().flatMap(lent), ...journalRows(input.sessionId)]) {
    const key = row.display
      ? `display:${row.display.kind}:${row.display.id}:${row.inputDisplay ? "input" : row.direction}:${row.turnId ?? ""}`
      : `row:${row.row}`;
    rows.delete(key);
    rows.set(key, row);
  }
  const kept = [];
  let bytes = 0;
  for (const row of [...rows.values()].toReversed()) {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + size <= ROWS_BYTES) {
      bytes += size;
      kept.push(row);
    }
  }
  // Older clients pass every returned row to ids, which accepts at most 500.
  return {
    status: "rows",
    rows: (input.parts === true ? kept : kept.slice(0, 500)).reverse(),
    recall: recentInputs(),
    ...(parent ? { parent } : input.fork === true && { orphan: true }),
  };
}

// Transcripts can exceed the maximum string length. Only decode whole lines.
function* transcriptLines(path) {
  const fd = openSync(path, "r");
  try {
    let pieces = [];
    for (
      let chunk = Buffer.alloc(1 << 20), read;
      (read = readSync(fd, chunk, 0, chunk.length, null)) > 0;
      chunk = Buffer.alloc(1 << 20)
    ) {
      let start = 0;
      for (let end; (end = chunk.indexOf(10, start)) >= 0 && end < read; start = end + 1) {
        yield Buffer.concat([...pieces, chunk.subarray(start, end)]).toString("utf8");
        pieces = [];
      }
      if (start < read) pieces.push(chunk.subarray(start, read));
    }
    if (pieces.length) yield Buffer.concat(pieces).toString("utf8");
  } finally {
    closeSync(fd);
  }
}
function names(line, wanted) {
  for (let at = line.indexOf('"uuid":"'); at >= 0; at = line.indexOf('"uuid":"', at + 8)) {
    if (wanted.has(line.slice(at + 8, line.indexOf('"', at + 8)))) return true;
  }
  return false;
}
const textOf = (content) =>
  content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
// Desktop surfaces can count all blocks or just text. Match by ID and content to disambiguate.
export function surfaceIds(input) {
  if (
    !Array.isArray(input.rows) ||
    input.rows.length > 500 ||
    !input.rows.every((row) => typeof row === "string" && ROW.test(row))
  ) {
    throw new Error("Invalid display rows");
  }
  const wanted = new Set(input.rows),
    found = new Map(),
    counts = new Map(),
    seen = new Set();
  const path = transcriptPath(input.sessionId);
  for (const line of path ? transcriptLines(path) : []) {
    if (!line.includes('"type":"assistant"') && !names(line, wanted)) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    } // A torn append.
    if (typeof record?.uuid !== "string" || seen.has(record.uuid)) continue;
    seen.add(record.uuid);
    const content = Array.isArray(record.message?.content) ? record.message.content : [];
    let last;
    if (record.type === "assistant" && typeof record.message?.id === "string") {
      const count = counts.get(record.message.id) || { blocks: 0, texts: 0 };
      counts.set(record.message.id, count);
      for (const block of content) {
        if (block?.type === "text") last = [count.texts++, count.blocks];
        count.blocks++;
      }
    }
    if (!wanted.has(record.uuid)) continue;
    const source =
      record.type === "attachment" && record.attachment?.type === "queued_command"
        ? record.attachment.source_uuid
        : undefined;
    const ids = last ? last.map((n) => `${record.message.id}-t${n}`) : typeof source === "string" ? [source] : [];
    found.set(record.uuid, {
      row: record.uuid,
      ids: [...new Set(ids)].filter((id) => ROW.test(id)),
      ...(last && { text: textOf(content) }),
    });
  }
  return { status: "ids", rows: [...found.values()], missing: input.rows.filter((row) => !found.has(row)) };
}

// A reload can leave two workers finishing the same answer. A lease gives one worker ownership.
const leaseDir = () => join(tmpdir(), "translator-leases");
const leaseFile = (input, kind) =>
  join(
    leaseDir(),
    `${createHash("sha256").update(`${input.sessionId}\n${input.lease}`).digest("hex").slice(0, 32)}.${kind}`,
  );
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const pause = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
function markDone(input) {
  try {
    mkdirSync(leaseDir(), { recursive: true, mode: 0o700 });
    writeFileSync(leaseFile(input, "done"), "", { mode: 0o600 });
  } catch {
    /* Best effort. */
  }
}
export async function holdLease(input, signal) {
  checkSession(input.sessionId);
  if (typeof input.lease !== "string" || !input.lease || input.lease.length > 200) throw new Error("Invalid lease");
  mkdirSync(leaseDir(), { recursive: true, mode: 0o700 });
  for (const name of readdirSync(leaseDir())) {
    // A day-old lease is long settled.
    try {
      if (Date.now() - statSync(join(leaseDir(), name)).mtimeMs > 86_400_000)
        rmSync(join(leaseDir(), name), { force: true });
    } catch {
      /* Gone. */
    }
  }
  const lock = leaseFile(input, "lock");
  for (;;) {
    if (signal?.aborted) return { status: "cancelled" };
    if (existsSync(leaseFile(input, "done"))) return { status: "done" };
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let pid;
      try {
        pid = Number(readFileSync(lock, "utf8"));
      } catch {
        continue;
      }
      if (alive(pid)) await pause(500, signal);
      else rmSync(lock, { force: true });
    }
  }
  try {
    process.stdout.write(JSON.stringify({ status: "held" }) + "\n");
    await pause(30 * 60_000, signal); // Until released, or for half an hour at most.
    return { status: "released" };
  } finally {
    try {
      if (readFileSync(lock, "utf8") === String(process.pid)) rmSync(lock, { force: true });
    } catch {
      /* Gone. */
    }
  }
}

// Restore only exact English matches within ten minutes of the same session’s translation.
// Use Claude Code’s history lock and recheck for appends before replacing the file.
export async function restoreHistory() {
  const none = { status: "history", restored: 0 };
  if (memoryOnly()) return none;
  let path;
  try {
    path = realpathSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "history.jsonl"));
  } catch {
    return none;
  }
  const marker = join(
    dirname(journalPath("history")),
    `.history-${createHash("sha256").update(path).digest("hex").slice(0, 16)}`,
  );
  let since = 0;
  try {
    since = Number(readFileSync(marker, "utf8")) || 0;
  } catch {
    /* First pass. */
  }
  const sessions = new Map();
  const pairs = (sessionId) => {
    if (!sessions.has(sessionId)) {
      const map = new Map();
      try {
        for (const r of readRecords(journalPath(sessionId))) {
          if (!humanInput(r) || r.direction !== "input" || r.status !== "translated" || typeof r.original !== "string")
            continue;
          for (const english of new Set([r.submitted, r.translated])) {
            if (typeof english === "string" && english.trim() && english !== r.original)
              map.set(english, [...(map.get(english) ?? []), { original: r.original, at: Date.parse(r.completedAt) }]);
          }
        }
      } catch {
        /* No journal: nothing to restore. */
      }
      sessions.set(sessionId, map);
    }
    return sessions.get(sessionId);
  };
  const same = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;
  for (let attempt = 0; attempt < 3; attempt++) {
    let before, text;
    try {
      before = lstatSync(path);
      if (!before.isFile() || before.nlink > 1) return none; // Never replace a link with a copy.
      text = readFileSync(path, "utf8");
    } catch {
      return none;
    }
    let restored = 0,
      latest = since;
    const lines = text.split("\n").map((line) => {
      if (!line.includes('"display"')) return line;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        return line;
      }
      if (
        !Number.isFinite(entry?.timestamp) ||
        entry.timestamp <= since ||
        typeof entry.display !== "string" ||
        typeof entry.sessionId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,80}$/u.test(entry.sessionId)
      )
        return line;
      latest = Math.max(latest, entry.timestamp);
      const near = (pairs(entry.sessionId).get(entry.display) ?? []).filter(
        ({ at }) => Math.abs(at - entry.timestamp) < 600_000,
      );
      if (!near.length || near.some(({ original }) => original !== near[0].original)) return line;
      restored++;
      return JSON.stringify({ ...entry, display: near[0].original });
    });
    if (restored) {
      const temp = `${path}.translator-${process.pid}`,
        lock = `${path}.lock`;
      let replaced = false;
      try {
        writeFileSync(temp, lines.join("\n"), { mode: before.mode & 0o777 });
        for (let wait = 0; ; wait++) {
          // Claude Code's own writes hold it for milliseconds.
          try {
            mkdirSync(lock);
            break;
          } catch (error) {
            if (error.code !== "EEXIST" || wait >= 20) return none;
            await pause(100);
          }
        }
        try {
          if (same(statSync(path), before)) {
            renameSync(temp, path);
            replaced = true;
          }
        } finally {
          rmdirSync(lock);
        }
      } catch {
        return none;
      } finally {
        if (!replaced) rmSync(temp, { force: true });
      }
      if (!replaced) continue; // Appended to meanwhile: read it again.
    }
    try {
      mkdirSync(dirname(marker), { recursive: true, mode: 0o700 });
      writeFileSync(marker, String(latest), { mode: 0o600 });
    } catch {
      /* Read again next time. */
    }
    return { status: "history", restored };
  }
  return none;
}
