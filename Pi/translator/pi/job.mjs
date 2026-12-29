import { randomUUID } from "node:crypto";
import { CONTRACT } from "../shared/history.mjs";
import { createTraceWriter } from "./trace.mjs";

function retryNote({ retry, retries, delayMs }) {
  const delay = delayMs < 1000 ? `${delayMs} ms` : `${delayMs / 1000} s`;
  return `Retry ${retry}/${retries} in ${delay}`;
}

// A prompt can be waiting behind another prompt without making a call of its own.
// A batch of tasks shares cancellation but gets a fresh journal and model names for each task.
export function createJob(owner, host) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, owner.signal, host].filter(Boolean));
  const { ctx, manager, assertCurrent } = owner;
  const translation = (calls, direction, source, show) => {
    const names = {};
    let writer, trace;
    const start = () => {
      assertCurrent();
      if (trace) return;
      const output = source.direction === "output";
      writer = createTraceWriter(manager, output ? "output" : "prompt");
      const record = {
        ...(output ? { schemaVersion: 1 } : { schemaVersion: 2, contract: CONTRACT }),
        requestId: randomUUID(),
        receivedAt: new Date().toISOString(),
        ...source,
        traceFile: writer.path,
      };
      writer.append({ ...record, status: "started" });
      trace = record;
    };
    const save = (outcome) => {
      start();
      const data = { ...trace, ...outcome, ...names, completedAt: new Date().toISOString() };
      writer.append(data);
      return data;
    };
    const status = (note) => {
      if (!signal.aborted && owner.current()) show(note);
    };
    const completion = calls.completion(ctx, names, {
      direction,
      assertCurrent,
      onRequest: () => status(),
      onRetry: (retry) => status(retryNote(retry)),
    });
    return {
      get recorded() {
        return !!trace;
      },
      names,
      start,
      save,
      completion,
    };
  };
  return { owner, controller, signal, translation };
}
