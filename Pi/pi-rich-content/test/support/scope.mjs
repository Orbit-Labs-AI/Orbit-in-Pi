import { recordingPi, recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { SessionScope } from "../../src/host/scope.ts";
import { createSettings } from "../../src/settings.ts";

export function sessionScope(cwd, { screen, ui, settings, context = {}, api = {} } = {}) {
  const { pi } = recordingPi(api);
  const { ctx } = recordingContext(cwd, context);
  Object.assign(ctx.ui, ui);
  ctx.sessionManager.getLeafId ??= () => ctx.sessionManager.getBranch().at(-1)?.id ?? null;
  const config = createSettings(cwd).load();
  for (const [key, value] of Object.entries(settings ?? {})) config.set(key, value);
  const scope = new SessionScope(pi, ctx, config, cwd);
  scope.surface.screen = screen;
  return scope;
}
