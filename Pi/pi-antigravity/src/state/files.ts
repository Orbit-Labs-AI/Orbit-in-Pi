import { statSync } from "node:fs";
import { editJsonFile, HOST_JSON_BYTES, isRecord, writeJsonAtomic, type JsonRecord } from "../kit/json.ts";
import { processState } from "../kit/process-state.ts";

interface Writes {
  frozen: boolean;
}

/** Kept in the process, not in this module: a runtime that outlives a /reload runs the modules of the load before. */
const writes = (): Writes =>
  processState(
    "orbit.pi-antigravity.state-writes.v1",
    () => ({ frozen: false }),
    (value): value is Writes => isRecord(value) && typeof value.frozen === "boolean",
  );

/** Before an uninstall deletes the state folder: a model refresh or a warm-up still in flight must not bring it back. */
export function freezeStateWrites(): void {
  writes().frozen = true;
}

export function allowStateWrites(): void {
  writes().frozen = false;
}

export function stateWritesBlocked(): boolean {
  return writes().frozen;
}

/** Writes a file of the state folder, unless an uninstall is deleting that folder. */
export function writeState(file: string, value: unknown): void {
  if (!stateWritesBlocked()) writeJsonAtomic(file, value);
}

/** Changes a file of the state folder that several Pi processes write, starting from what it has now. */
export function editState(
  file: string,
  edit: (current: JsonRecord | undefined) => JsonRecord,
  afterWrite?: () => void,
): void {
  if (!stateWritesBlocked()) editJsonFile(file, edit, HOST_JSON_BYTES, afterWrite);
}

/** When something was last written to a file; 0 while there is none, or nothing in it. */
export function changedAt(file: string): number {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.size ? stat.mtimeMs : 0;
}

/** Changes whenever the file does; empty while there is none. */
export function fileStamp(file: string): string {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}` : "";
}
