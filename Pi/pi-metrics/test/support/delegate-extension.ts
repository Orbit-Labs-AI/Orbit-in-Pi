import type { EventBus, ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

interface Bridge {
  createAgentMetricsBridgeV2(options: object): ExtensionFactory;
}

/** Sends what the bridge reports to the metrics in the same Pi. */
const reportTo = (events: EventBus) => (report: unknown) => events.emit("orbit.pi-metrics.agent.v2", report);

/** A tool that answers with an agent in this process, which reports through the bridge Pi Metrics ships. */
export default function delegateExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "delegate",
    label: "Delegate",
    description: "Hands a task to an agent",
    parameters: Type.Object({}),
    async execute(toolCallId, _params, _signal, _onUpdate, ctx) {
      const { createAgentMetricsBridgeV2 } = (await import(process.env.METRICS_BRIDGE ?? "")) as Bridge;
      const agentDir = process.env.PI_CODING_AGENT_DIR ?? "";
      const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
      const { sessionManager, cwd, model, modelRegistry } = ctx;
      const resourceLoader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        extensionFactories: [
          createAgentMetricsBridgeV2({
            source: "delegate",
            agentId: "helper",
            mode: "teamwork",
            parentAgentId: null,
            sessionId: sessionManager.getSessionId(),
            anchorId: sessionManager.getLeafId(),
            toolCallId,
            emit: reportTo(pi.events),
          }),
        ],
      });
      await resourceLoader.reload();
      const { session } = await createAgentSession({
        cwd,
        agentDir,
        ...(model ? { model } : {}),
        modelRuntime: modelRegistry.runtime,
        tools: [],
        resourceLoader,
        settingsManager,
        sessionManager: SessionManager.inMemory(cwd),
      });
      await session.bindExtensions({ mode: "json" });
      await session.prompt("Help.");
      session.dispose();
      return { content: [{ type: "text", text: "Helped." }], details: {} };
    },
  });
}
