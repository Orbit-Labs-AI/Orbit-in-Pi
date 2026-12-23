import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Accounts } from "./accounts/accounts.ts";
import { Decisions } from "./decisions/decisions.ts";
import { CredentialGuard } from "./guard/guard.ts";
import { AuthFile } from "./host/auth-file.ts";
import { IDENTITY, UNINSTALL_FLAG } from "./identity.ts";
import { PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { TerminalSession } from "./package/terminal.ts";
import { openSettings } from "./settings.ts";

export default async function piModels(pi: ExtensionAPI): Promise<void> {
  const agentDir = getAgentDir();
  const settings = openSettings(agentDir);
  const auth = new AuthFile(agentDir);
  const lifecycle = new PackageLifecycle(pi, agentDir, IDENTITY);
  const guard = new CredentialGuard(auth);
  const decisions = new Decisions(pi, agentDir, auth, settings);
  const accounts = new Accounts(pi, agentDir, auth, settings);
  const features = [decisions, accounts];
  const terminal = new TerminalSession({ pi, lifecycle, settings, features, accounts });

  lifecycle.register(pi);
  pi.registerFlag(UNINSTALL_FLAG, {
    description: "Remove Pi Models: its registration, settings, model references and the sign-ins it added",
    type: "boolean",
    default: false,
  });
  // First of all, and with no setting that turns it off.
  pi.on("tool_result", (event) => guard.check(event));
  for (const feature of features) await feature.apply();

  pi.on("session_start", async (_event, ctx) => {
    if (terminal.ended) return;
    void decisions.attach(ctx.modelRegistry);
    const started = accounts.start();
    await Promise.all([started, terminal.start(ctx, started)]);
  });
  pi.on("model_select", ({ model }, ctx) => terminal.modelSelected(model.provider, ctx));
  pi.on("session_shutdown", ({ reason }) => {
    terminal.end();
    for (const feature of features) {
      if (reason === "reload") feature.withdraw();
      else feature.dispose();
    }
  });
}
