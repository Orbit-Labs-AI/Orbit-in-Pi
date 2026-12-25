import type { ChildProcess } from "node:child_process";

export type Params = Readonly<Record<string, unknown>>;

export class DevTools {
  constructor(child: ChildProcess, options?: { timeoutMs?: number; maxBytes?: number });
  readonly running: boolean;
  readonly exited: Promise<void>;
  denyPermissions(browserContextId?: string): Promise<void>;
  openTarget(options: Params): Promise<{ targetId: string; sessionId: string }>;
  call<T = unknown>(method: string, params?: Params, session?: string, timeoutMs?: number): Promise<T>;
  listen(session: string, listener: (method: string, params: Params) => void): () => void;
}
