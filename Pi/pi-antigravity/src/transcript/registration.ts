import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../kit/json.ts";
import { lazy } from "../kit/lazy.ts";
import { processState } from "../kit/process-state.ts";

const renderersModule = lazy(() => import("./renderers.ts"));

interface Terminal {
  hasSession: boolean;
}

/** Pi draws every later session before it tells of it, so from the first one on the code is there at once. */
export async function registerDrawing(pi: ExtensionAPI): Promise<void> {
  const terminal = processState(
    "orbit.pi-antigravity.terminal.v1",
    () => ({ hasSession: false }),
    (value): value is Terminal => isRecord(value) && typeof value.hasSession === "boolean",
  );
  const register = async (): Promise<void> => (await renderersModule()).registerRenderers(pi);
  if (terminal.hasSession) {
    await register();
    return;
  }
  pi.on("session_start", async (_event, { mode }) => {
    if (mode !== "tui") return;
    terminal.hasSession = true;
    await register();
  });
}
