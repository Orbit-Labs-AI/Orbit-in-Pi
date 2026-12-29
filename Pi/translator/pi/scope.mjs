// A move can keep both the session ID and the manager. A replacement can invalidate the getters themselves.
export function createScope() {
  let branch = new AbortController();
  const leaving = [];
  const leave = (ctx, ending) => {
    if (branch.signal.aborted) return;
    // Restore drafts and record interrupted output while the old branch can still accept them.
    try {
      for (const stop of leaving) stop(ctx, ending);
    } finally {
      branch.abort(new Error("Session changed while translating"));
      if (!ending) branch = new AbortController();
    }
  };
  return {
    get signal() {
      return branch.signal;
    },
    capture(ctx) {
      const manager = ctx.sessionManager;
      const id = manager.getSessionId?.();
      const signal = branch.signal;
      const current = (candidate = ctx) => {
        try {
          return !signal.aborted && candidate.sessionManager === manager && manager.getSessionId?.() === id;
        } catch {
          return false;
        }
      };
      const assertCurrent = () => {
        if (!current()) throw new Error("Session changed while translating");
      };
      return { ctx, manager, signal, current, assertCurrent };
    },
    onLeave(stop) {
      leaving.push(stop);
    },
    move: (ctx) => leave(ctx, false),
    dispose: (ctx) => leave(ctx, true),
  };
}
