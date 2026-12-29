import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TaskSummary } from "../tasks/summary.ts";

/** Sessions keep what is written under these names, and Pi Metrics reads the status line: they never change. */
export const STATUS_KEY = "pi-background-task";
export const COMPLETION_MESSAGE = "pi-background-task:completion";
export const OUTPUT_ENTRY = "pi-background-task:output";
export const STARTED_ENTRY = "pi-background-task:started";

export interface CompletionDetails {
  readonly tasks: readonly Pick<TaskSummary, "taskId" | "name" | "status" | "exitCode" | "durationMs" | "logPath">[];
}

export interface OutputEntry {
  readonly title: string;
  readonly body: string;
  readonly timestamp: number;
}

export function writeOutput(pi: Pick<ExtensionAPI, "appendEntry">, title: string, body: string): void {
  pi.appendEntry<OutputEntry>(OUTPUT_ENTRY, { title, body, timestamp: Date.now() });
}
