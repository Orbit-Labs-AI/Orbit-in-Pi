import type { AgentObservationV2 } from "../kit/metrics/contract.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { stepObservation, type ObservationTarget } from "./observations.ts";
import { StepCursors, type StepReading } from "./step-cursors.ts";

/** What the workers of a Swarm did, step by step; the coordinator's steps belong to Pi's own replies. */
export class SwarmObservations {
  readonly #cursors = new StepCursors();

  collect(swarm: SwarmStatus, reader: StepReading, accountId: string, target: ObservationTarget): AgentObservationV2[] {
    return swarm.workers.flatMap(({ name, conversationId, model, startedBy }) => {
      // What subagents use is reported with the other conversations AGY starts.
      if (startedBy) return [];
      const origin = {
        source: "antigravity-swarm",
        mode: "swarm" as const,
        agentId: name,
        parentAgentId: swarm.coordinator.name,
        conversationId,
        provider: accountId,
        ...(model ? { model } : {}),
      };
      return this.#cursors.take(reader, conversationId).map((step) => stepObservation(step, origin, target));
    });
  }
}
