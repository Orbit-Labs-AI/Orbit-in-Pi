import type { SessionScope } from "../host/scope.ts";
import { processState } from "../kit/process-state.ts";
import type { PageItem } from "../viewer/media.ts";
import type { Connection } from "./connection.ts";
import type { Driver } from "./place.ts";

type Handoff =
  | { readonly kind: "dismissed" }
  | {
      readonly kind: "live";
      readonly connection: Connection;
      readonly driver: Driver | "window";
      readonly key: string;
      readonly waiting?: PageItem | undefined;
    };

type Pending = { readonly state: Handoff; readonly timer: NodeJS.Timeout };

const waiting = () =>
  processState<Map<string, Pending>>(
    "orbit.rich-content.viewer.v3",
    () => new Map(),
    (value): value is Map<string, Pending> => value instanceof Map,
  );
const session = (scope: SessionScope) => scope.agentDir + "\0" + scope.ctx.sessionManager.getSessionId();

export function handoff(scope: SessionScope, state: Handoff): void {
  const id = session(scope);
  if (state.kind === "live") state.connection.listen(undefined);
  const timer = setTimeout(() => {
    waiting().delete(id);
    if (state.kind === "live") void state.connection.dispose();
  }, 15_000).unref();
  waiting().set(id, { state, timer });
}

export function resume(scope: SessionScope): Handoff | undefined {
  if (!waiting().size) return undefined;
  const id = session(scope);
  const saved = waiting().get(id);
  if (!saved) return undefined;
  waiting().delete(id);
  clearTimeout(saved.timer);
  const { state } = saved;
  if (state.kind === "dismissed" || state.connection.live) return state;
  if (state.connection.dismissed) return { kind: "dismissed" };
  scope.notifySoon("The viewer stopped during reload. Open an item to start it again.", "warning");
  return undefined;
}
