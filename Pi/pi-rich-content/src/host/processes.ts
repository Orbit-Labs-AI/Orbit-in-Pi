import type { ChildProcess } from "node:child_process";

/** What happens to a child that still runs when this process exits. A suspended one does not hear their pipe close. */
export function whenLeftBehind(child: ChildProcess, act: () => unknown): void {
  if (child.pid === undefined) return;
  process.once("exit", act);
  child.once("exit", () => process.off("exit", act));
}
