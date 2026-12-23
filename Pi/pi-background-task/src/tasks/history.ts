import { orUndefined } from "../async.ts";
import { instanceStart } from "../records/names.ts";
import type { TaskRecord } from "../records/record.ts";
import type { TaskStore } from "../records/store.ts";
import { hasExited, ownerIsGone } from "./owner.ts";

const RETENTION_MS = 14 * 24 * 60 * 60 * 1_000;

/** Removes what exited Pi processes left, once the last of their tasks ended two weeks ago. */
export async function pruneHistory(store: TaskStore, now = Date.now()): Promise<void> {
  const cutoff = now - RETENTION_MS;
  for (const instanceId of await store.instances()) {
    // Nothing that a Pi started after the cutoff ended before it: these are not read.
    const started = instanceStart(instanceId);
    if (started === undefined || started >= cutoff || !hasExited(instanceId)) continue;
    const records = await store.records(instanceId);
    const expired = await Promise.all(records.map((record) => orUndefined(endedBefore(record, cutoff))));
    if (expired.every(Boolean)) await orUndefined(store.removeInstance(instanceId, records));
  }
}

async function endedBefore(record: TaskRecord, cutoff: number): Promise<boolean> {
  const meta = await orUndefined(record.meta());
  if (!meta || !ownerIsGone(meta)) return false;
  const result = await record.result();
  return result !== undefined && Date.parse(result.endedAt) < cutoff;
}
